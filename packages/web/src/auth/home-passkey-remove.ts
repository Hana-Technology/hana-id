// Passport Home's "Remove this passkey" for a backup (the Tech Lead's decision of 2026-12-11, D1042, which supersedes
// D1005 question 6 and D1028 question 9 (a); docs/passkey-spec.md "Removing a passkey", section 6): on the passkey's row
// of a wallet made with a passkey, for a Google sign-in that already opens that wallet on Journear's shared Google
// client. One press, then the confirmation (D881's shape: asked first, Go back changes nothing), a fresh Google sign-in
// of the same account, one `POST /v1/home/link/retire` for that one wallet, and its outcome, all in the row
// (home-sign-ins.ts mounts it). Home borrows no app key (D902): the person stands in for the app twice, with Home's
// live sign-in and the fresh proof.
//
// The steps, each of which can only stop with nothing sent to the API (fail closed), as "Cancel this link" does
// (home-link-cancel.ts, whose child window, relay and checks these are):
//   1. "Remove this passkey" asks first: the wait ("Takes 7 days. You can stop it until then.", the contract's own
//      `retire_delay_ms`), the "move your money" line, and that Google will ask again;
//   2. "Start removal" opens the child `/login?mode=home` in the click (before any await), then, while it loads, reads
//      the wallet's ways to sign in again on both NEAR providers (they must agree) and checks on NEAR that the shared
//      client still opens this wallet. This sign-in must still open the wallet, the wallet must still be a passkey's,
//      and no removal may be waiting or in force, with the account's root and epoch as the chain has them now;
//   3. the child gets `hana:home-retire-params` (it recomputes the `retire-root` nonce itself: the root is the passkey,
//      the actor this sign-in) and Google signs the person in again (`max_age=0`, the account chooser);
//   4. Google's answer comes back through the login relay; the token is checked against Google's keys, for the shared
//      client, this change's nonce, and the same account as Home's sign-in (never sent otherwise);
//   5. one `POST /v1/home/link/retire`, never sent a second time by the page.
//
// Outcomes (the chosen lines, D1017 and D1027: A, B, D, F, G to O), never on the API's word alone (as the reviews of
// pieces 6-5 and 6-6 required): after every answer the ways to sign in are read again on both NEAR providers, and a
// result is shown only where the chain agrees with it. "Removal started" (D) only when the API said so AND both
// providers show this sign-in's own removal waiting; a removal already waiting shows who asked and when it stops (K: F
// or D1017's line 6); one in force, "Too late. Passkey removed on …" (L); refused before anything ran and nothing
// waiting on chain, "Removal not started" (G) with the reason (H, I, M, N in Home's existing forms); anything the page
// can't be sure of, "We couldn't check the removal" (O) with "Show again".
//
// AN EMAIL BACKUP (D1046) asks the same way, with a code in place of Google's window: Home signed in by email, in a
// wallet whose scope lists its own email client. The confirmation says a code will be sent (D881's line); "Start
// removal" makes the same fresh read and the route's check on NEAR, then asks the issuer's Home route for a removal
// code (`POST /v1/email/home/start`, `kind: 'retire'`: the root, the epoch and the salt; the issuer fixes the action
// and computes the actor from the address, and mails only an active backup of that wallet), shows the code's own
// screens (home-email.ts), checks the token is this request's (its nonce, the scope's email client, the env's issuer,
// unexpired, Home's own `sub`), and sends the one request. No child window opens. Every outcome is the same.
//
// SECURITY: the token (Google's or the issuer's) is held only until the request is sent, then dropped; the relay keys
// and the salt are zeroed. Nothing here is written to storage, a URL, a log or a message other than the child's
// parameters (public values and the relay key). Every text is a text node. The page builds a `retire-root` nonce only
// here, only for this sign-in's own identity key, and only after the confirmation.
import {
  ApiError,
  EXPORT_MAX_AUTH_AGE_MS,
  type Jwk,
  RELAY_KEY_BYTES,
  RETIRE_ROOT_ACTION,
  type RelayReadResponse,
  type WindowMessage,
  base64UrlEncode,
  decryptRelayPayload,
  fromHex,
  isJsonFormToken,
  isRelayToken,
  linkChangeNonce,
  parseWindowMessage,
  randomBytes,
  relayIdFor,
  verifyGoogleIdToken,
} from '@hana-id/core';
import { removalWaitText } from '@hana-id/core/removal-text';
import type { AuthApi } from './api.ts';
import type { ServerClock } from './clock.ts';
import { type Child, type Dom, supportCode } from './dom.ts';
import type { HomeApi, HomeConfig, HomeIdentity, HomeScope } from './home-api.ts';
import { type HomeEmailApi, type HomeEmailStep, emailTokenClaims, homeEmailStep } from './home-email.ts';
import { CANCEL_TEXT, HOME_CANCEL_LOGIN_LIMIT_MS, HOME_GATE_401_CODES, cancelOutcome } from './home-link-cancel.ts';
import { plainProblem } from './home-problems.ts';
import type { NearReader } from './near-rpc.ts';
import { type GestureCheck, type PageWindow, randomName } from './page-window.ts';
import { BTN, alert } from './ui.ts';

/** The sign-in child's path and query: the same child as Home's own sign-in and its cancel, with another message. */
const LOGIN_CHILD = '/login?mode=home';
const RELAY_WAIT_S = 25;
const CHILD_WATCH_MS = 500;
const SALT_BYTES = 32;

/**
 * Every line of the flow, as the Tech Lead chose them (D1017: the title, the wait and the "move your money" line;
 * D1027: A, B, D, F, G, L, O and line 6; D881: the Google check), in one place (the plain-words check reads this file).
 * The sign-in step, the reasons under "Removal not started", the devices lines and the buttons are Home's existing
 * ones (`CANCEL_TEXT`, D902). Nothing else is drawn in words.
 */
export const HOME_REMOVE_TEXT = Object.freeze({
  /** D1017: the title; Home's row button (D1027, A's note: "Home's row button stays 'Remove this passkey'"). */
  button: 'Remove this passkey',
  confirmTitle: 'Remove this passkey',
  /** D1017: "Takes 7 days. You can stop it until then.", the wait written from the contract's own (`removalWaitText`). */
  takesStart: 'Takes ',
  takesEnd: '. You can stop it until then.',
  /** The decided "move your money" line (the Tech Lead's S2 of 2026-12-10), on every removal screen. */
  money: 'Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.',
  /** D881: the confirmation's muted line for a Google check. */
  checkGoogle: 'Google will ask you to sign in again to check it’s you.',
  /** D881: the confirmation's muted line for a code check (the sign-in window's own, email-page.ts `CHANGE_TEXT.checkEmail`). */
  checkEmail: 'We’ll send one more code to your email address to check it’s you.',
  /** A: the button that confirms a request. */
  start: 'Start removal',
  /** B: while the request is sent. */
  starting: 'Starting the removal',
  /** D: after a request. */
  startedTitle: 'Removal started',
  stopsStart: 'This passkey stops working on ',
  stopsEnd: '.',
  /** G: the failure title. */
  notStartedTitle: 'Removal not started',
  /** F: a removal this sign-in asked for is waiting. */
  youAskedStart: 'You asked to remove this passkey. It stops working on ',
  /** D1017's line 6 (as changed by D1027): a removal another sign-in asked for is waiting. */
  otherAskedStart: 'Another sign-in asked to remove the passkey. It stops working on ',
  askedEnd: '.',
  /** L: the removal is already in force. */
  tooLateStart: 'Too late. Passkey removed on ',
  /** O: nobody can tell. */
  unknownTitle: 'We couldn’t check the removal',
  unknown: 'Something went wrong, so we can’t tell whether the removal started. Sign in again to check.',
});

/** "Takes 7 days. You can stop it until then.", for the contract's wait. */
export const removeTakesText = (retireDelayMs: number): string => `${HOME_REMOVE_TEXT.takesStart}${removalWaitText(retireDelayMs)}${HOME_REMOVE_TEXT.takesEnd}`;

/**
 * Why a request didn't start, by group: `you` (the proof wasn't this sign-in's, or couldn't be checked as it),
 * `changed` (the ways to sign in changed), `now` (refused before anything was sent), `check` (the Google check didn't
 * finish), `signed_out` (Home's own sign-in ended).
 */
export type RemoveGroup = 'you' | 'changed' | 'now' | 'check' | 'signed_out';

/** A removal of the wallet's passkey as the chain shows it (the section's own two-provider read). */
export type RemovalOnChain =
  | { readonly inForce: false; readonly atMs: number; readonly waitMs: number; readonly requestedAtMs: number; readonly byViewer: boolean }
  | { readonly inForce: true; readonly atMs: number; readonly waitMs: number };

/** A fresh read of the wallet's ways to sign in, as the section's own read gives it. */
export type RemoveRead =
  | { ok: true; rootKey: string; epoch: number; viewerKey: string; viewerActive: boolean; rootPasskey: boolean; removal: RemovalOnChain | null }
  | { ok: false; code: string };

/** What the API's answer says, before the chain is asked. */
export type RemoveAnswer =
  | { kind: 'done'; sharesRevoked: boolean }
  /** `removal_waiting`: one already waits. */
  | { kind: 'waiting'; code: string }
  /** `sign_in_removed`: the passkey's removal is already in force. */
  | { kind: 'too_late'; code: string }
  | { kind: 'not_started'; group: RemoveGroup; code: string }
  | { kind: 'unknown'; code: string };

/** What the page shows. Dates are the chain's own, never the API's. */
export type RemoveOutcome =
  | { kind: 'done'; atMs: number; waitMs: number; sharesRevoked: boolean }
  | { kind: 'waiting'; byViewer: boolean; atMs: number; waitMs: number }
  | { kind: 'too_late'; atMs: number; waitMs: number }
  | { kind: 'not_started'; group: RemoveGroup; code: string }
  | { kind: 'unknown'; code: string };

/** What an answer of `POST /v1/home/link/retire` that wasn't a success means (fail closed: unknown unless certain). */
export function removeAnswer(err: unknown): RemoveAnswer {
  if (!(err instanceof ApiError)) return { kind: 'unknown', code: 'api_unavailable' };
  const code = /^[a-z][a-z0-9_]{0,63}$/u.test(err.code) ? err.code : 'error';
  const reason = typeof err.details.reason === 'string' ? err.details.reason : null;
  // Prechecked (`link_refused`) or the contract's own reverted answer, with the rule that refused it.
  if ((code === 'link_refused' || code === 'contract_rejected') && reason === 'removal_waiting') return { kind: 'waiting', code: 'removal_waiting' };
  if (code === 'sign_in_removed' || (code === 'contract_rejected' && reason === 'sign_in_removed')) return { kind: 'too_late', code: 'sign_in_removed' };
  // Home's own sign-in refused (before anything is read): only the gate's 401s sign the person out of Home.
  if (err.status === 401) return { kind: 'not_started', group: HOME_GATE_401_CODES.has(code) ? 'signed_out' : 'now', code };
  // The route refuses a proof it can't take with 403 (Home's gate keeps 401 for Home's own sign-in), before any relay.
  if (err.status === 403) return { kind: 'not_started', group: 'you', code };
  // The route itself is not there (passkeys off, or a contract before layout v7): nothing ran.
  if (err.status === 404 && code === 'not_found') return { kind: 'not_started', group: 'now', code };
  const o = cancelOutcome(err);
  return o.kind === 'unknown' ? o : { kind: 'not_started', group: o.group, code: o.code };
}

/**
 * The outcome the page may show, from the API's answer and the ways to sign in read again on both providers right
 * after it (`read` not ok: the read failed or the providers disagree). Fail closed: a result is shown only where the
 * chain agrees with it; anything else is O.
 */
export function removeChecked(a: RemoveAnswer, read: RemoveRead): RemoveOutcome {
  const unknown = (): RemoveOutcome => ({ kind: 'unknown', code: a.kind === 'done' ? 'unchecked' : a.code });
  if (!read.ok || !read.rootPasskey) return unknown();
  const r = read.removal;
  const late = (x: Extract<RemovalOnChain, { inForce: true }>): RemoveOutcome => ({ kind: 'too_late', atMs: x.atMs, waitMs: x.waitMs });
  const waits = (x: Extract<RemovalOnChain, { inForce: false }>): RemoveOutcome => ({ kind: 'waiting', byViewer: x.byViewer, atMs: x.atMs, waitMs: x.waitMs });
  switch (a.kind) {
    case 'done':
      // Started only when both providers show this sign-in's own removal waiting.
      return r && !r.inForce && r.byViewer ? { kind: 'done', atMs: r.atMs, waitMs: r.waitMs, sharesRevoked: a.sharesRevoked } : unknown();
    case 'waiting':
      // One waits (K): who asked and when it stops, from the chain. In force by now: too late. None: can't tell.
      if (!r) return unknown();
      return r.inForce ? late(r) : waits(r);
    case 'too_late':
      return r?.inForce ? late(r) : unknown();
    case 'unknown':
      // A lost answer may still land: only what the chain already shows is said.
      if (!r) return unknown();
      return r.inForce ? late(r) : waits(r);
    case 'not_started':
      // Refused before anything ran: nothing should wait. The chain says otherwise: one waits (K), or took force (L).
      if (!r) return a;
      return r.inForce ? late(r) : waits(r);
  }
}

/**
 * The reason lines of "Removal not started", by group (Home's existing forms of H, I, M and N). `google`: the check
 * was Google's (the second line of `you` is about picking a Google account; a code check has no such line).
 */
export function removeReason(group: RemoveGroup, code: string, google = true): string[] {
  switch (group) {
    case 'you':
      return google ? [CANCEL_TEXT.notYou, CANCEL_TEXT.notYouGoogle] : [CANCEL_TEXT.notYou];
    case 'changed':
      return [CANCEL_TEXT.changed, CANCEL_TEXT.changedNext];
    case 'check':
      return [code === 'popup_blocked' ? plainProblem('popup_blocked').text : CANCEL_TEXT.notChecked];
    case 'signed_out':
      return [plainProblem('home_signed_out').text];
    case 'now':
      return [code === 'home_signing_in' ? plainProblem('home_signing_in').text : CANCEL_TEXT.notNow];
  }
}

export interface HomePasskeyRemoveDeps {
  win: PageWindow;
  d: Dom;
  /** This page's origin (the sign-in child's and Home's). */
  authOrigin: string;
  signer: string;
  api: Pick<HomeApi, 'retire'>;
  relay: Pick<AuthApi, 'readRelay'>;
  near: Pick<NearReader, 'view'>;
  jwks: (kid: string) => Promise<Jwk | null>;
  clock: ServerClock;
  sleep: (ms: number) => Promise<void>;
  isGesture: GestureCheck;
  /**
   * Home's live Google or email sign-in, or null: its identity signs the request, its `sub` must be the proof's.
   * `email`: the address Home is signed in as (memory only), only for an email sign-in: the removal code goes to it.
   */
  session: () => { identity: HomeIdentity; sub: string; email?: string } | null;
  /** The issuer's Home route (D1046), or null/absent in an env without one: then an email sign-in is offered nothing. */
  email?: Pick<HomeEmailApi, 'startRetire' | 'resend' | 'verify'> | null;
  /** The env's email issuer (`iss`): a removal code's token must be its own. */
  emailIss?: string | undefined;
  config: () => HomeConfig | null;
  /** Whether Home's own sign-in child is open: one child at a time, and that one comes first. */
  signingIn: () => boolean;
  /** Reads the wallet's ways to sign in again (both providers, as the section does). */
  read: (scopeId: string) => Promise<RemoveRead>;
  /** The date words of a removal (home-sign-ins.ts `removalDate`). */
  date: (atMs: number, waitMs: number) => string;
  /** The API refused Home's sign-in itself (a 401). */
  onSignedOut: () => void;
  /** After a result that changed what the list shows, or "Show again": the section reads the list again. */
  showAgain: () => void;
  /** Something on screen changed: the section draws again. */
  changed: () => void;
  track: (p: Promise<unknown>) => void;
}

/** `checking` and `code` are an email backup's: the fresh read before a code is asked for, then the code's screens. */
export type HomePasskeyRemoveStage = 'confirm' | 'signing_in' | 'checking' | 'code' | 'working' | 'result';

export interface HomePasskeyRemove {
  readonly stage: HomePasskeyRemoveStage | null;
  readonly scopeId: string | null;
  readonly outcome: RemoveOutcome | null;
  readonly childName: string | null;
  /** The shared Google client this wallet's request would use, or null when Home can't ask here. */
  clientFor(scope: HomeScope): string | null;
  /** Whether an email sign-in can ask here (D1046): the env has the issuer's Home route and the scope an email client. */
  emailFor(scope: HomeScope): boolean;
  /** "Remove this passkey" on the passkey's row (`i`: its place in the list): the confirmation. `retireDelayMs`: the contract's wait. */
  ask(scope: HomeScope, retireDelayMs: number, i: number): void;
  /** The row's own part: the button, or the flow's step or result on it. */
  panel(scope: HomeScope, retireDelayMs: number, i: number, disabled: boolean): HTMLElement;
  /** A message to the page: true when it was this flow's child's hello. */
  onMessage(e: MessageEvent): boolean;
  /** The user left the app's page: anything not yet sent ends (closed child, nothing sent); a request in flight runs on. */
  leave(): void;
  /** Signed out or another account: everything ends. */
  drop(): void;
}

interface Pending {
  scope: HomeScope;
  clientId: string;
  sub: string;
  identity: HomeIdentity;
  /** An email backup's request: the address the code goes to (Home's own sign-in's). Null: a Google request. */
  address: string | null;
  /** Set once the fresh read and the route check passed. */
  call: { epoch: number; salt: Uint8Array; nonce: string } | null;
  relay: { id: string; key: Uint8Array; readKey: Uint8Array; params: WindowMessage<'hana:home-retire-params'>; helloAccepted: boolean } | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function startHomePasskeyRemove(deps: HomePasskeyRemoveDeps): HomePasskeyRemove {
  const { win, d, isGesture, clock } = deps;
  let stage: HomePasskeyRemoveStage | null = null;
  let scope: HomeScope | null = null;
  let outcome: RemoveOutcome | null = null;
  /** The wait the confirmation says (the contract's, as the section read it). */
  let waitMs = 0;
  let pending: Pending | null = null;
  let child: Window | null = null;
  let childName: string | null = null;
  /** An email backup's code screens while they are up (D1046), and the element they draw in. */
  let emailStep: HomeEmailStep | null = null;
  let emailBox: HTMLElement | null = null;
  /** Whether the request under way (or just ended) was checked by Google: picks the reason lines. */
  let byGoogle = true;
  /** Raised whenever what is in progress is dropped: an answer from before it is thrown away. */
  let run = 0;

  const button = (label: string, id: string, onClick: () => void, o: { kind?: keyof typeof BTN; disabled?: boolean } = {}): HTMLButtonElement => {
    const b = d.h('button', { class: `${BTN[o.kind ?? 'secondary']} jp-btn-sm`, attrs: { type: 'button', id } }, label);
    if (o.disabled) b.setAttribute('disabled', '');
    b.addEventListener('click', (e) => {
      if (isGesture(e)) onClick();
    });
    return b;
  };
  const focus = (id: string): void => {
    try {
      win.document.getElementById(id)?.focus();
    } catch {
      // Focus is a convenience.
    }
  };
  const show = (): void => {
    deps.changed();
    focus('home-passkey-remove-title');
  };

  function wipe(): void {
    if (pending) {
      pending.call?.salt.fill(0);
      if (pending.relay) {
        pending.relay.key.fill(0);
        pending.relay.readKey.fill(0);
        pending.relay.params.relayKey.fill(0);
        pending.relay.params.salt.fill(0);
      }
    }
    pending = null;
  }
  function closeChild(): void {
    try {
      child?.close();
    } catch {
      // Already closed.
    }
    child = null;
  }
  function endCode(): void {
    emailStep?.end();
    emailStep = null;
    emailBox = null;
  }
  function end(): void {
    run += 1;
    wipe();
    closeChild();
    endCode();
    stage = null;
    scope = null;
    outcome = null;
  }
  /** Ends what is in progress on a result (nothing is sent after this). */
  function finish(o: RemoveOutcome): void {
    run += 1;
    wipe();
    closeChild();
    endCode();
    stage = 'result';
    outcome = o;
    show();
  }
  const notStarted = (group: RemoveGroup, code: string): void => finish({ kind: 'not_started', group, code });

  function clientFor(s: HomeScope): string | null {
    if (s.coverage !== 'shared') return null;
    return s.googleClientId ?? deps.config()?.sharedGoogleClientId ?? null;
  }

  function emailFor(s: HomeScope): boolean {
    return !!deps.email && s.coverage === 'email';
  }

  /** Whether the scope still lists its own email client, read from NEAR by this page itself (the API only said so). */
  async function checkEmailRoute(scopeId: string): Promise<'ok' | 'not_covered' | 'near_unreadable'> {
    try {
      const onChain = await deps.near.view(deps.signer, 'get_scope', { scope_id: scopeId });
      if (onChain === null) return 'not_covered';
      if (!isObj(onChain) || !Array.isArray(onChain.clients)) return 'near_unreadable';
      return onChain.clients.some((c) => Array.isArray(c) && c.length === 2 && c[0] === 'email' && c[1] === `email:${scopeId}`) ? 'ok' : 'not_covered';
    } catch {
      return 'near_unreadable';
    }
  }

  /** Whether the shared client still opens this wallet, read from NEAR by this page itself (the API only named it). */
  async function checkRoute(scopeId: string, clientId: string): Promise<'ok' | 'not_covered' | 'near_unreadable'> {
    try {
      const [onChain, config] = await Promise.all([deps.near.view(deps.signer, 'get_scope', { scope_id: scopeId }), deps.near.view(deps.signer, 'get_config', {})]);
      if (onChain === null) return 'not_covered';
      if (!isObj(onChain) || typeof onChain.allow_shared !== 'boolean' || !isObj(config) || !Array.isArray(config.shared_clients)) return 'near_unreadable';
      const listed = config.shared_clients.some((c) => Array.isArray(c) && c.length === 2 && c[0] === 'google' && c[1] === clientId);
      return onChain.allow_shared && listed ? 'ok' : 'not_covered';
    } catch {
      return 'near_unreadable';
    }
  }

  /** "Start removal": the child in the click, then the fresh read and the route while it loads. */
  function go(): void {
    if (stage !== 'confirm' || !scope) return;
    if (deps.signingIn()) return notStarted('now', 'home_signing_in');
    const live = deps.session();
    if (!live || !live.identity.usable) return notStarted('signed_out', 'home_signed_out');
    byGoogle = live.email === undefined;
    if (live.email !== undefined) {
      // An email backup (D1046): no window opens; the fresh read and the route first, then the code.
      if (!emailFor(scope)) return notStarted('now', 'not_covered');
      run += 1;
      stage = 'checking';
      const p: Pending = { scope, clientId: '', sub: live.sub, identity: live.identity, address: live.email, call: null, relay: null };
      pending = p;
      show();
      deps.track(prepareEmail(run, p));
      return;
    }
    const clientId = clientFor(scope);
    if (!clientId) return notStarted('now', 'not_covered');
    run += 1;
    const mine = run;
    childName = randomName('hana-home-remove-');
    child = win.open(`${deps.authOrigin}${LOGIN_CHILD}`, childName, 'popup,width=480,height=640');
    if (!child) return notStarted('check', 'popup_blocked');
    stage = 'signing_in';
    const p: Pending = { scope, clientId, sub: live.sub, identity: live.identity, address: null, call: null, relay: null };
    pending = p;
    show();
    const opened = child;
    // A child closed before it connected: nothing was sent. After the hello the handle isn't watched, because Google's
    // pages may make it report `closed`; Go back and the time limit cover that.
    const watch = setInterval(() => {
      if (run !== mine || child !== opened || stage !== 'signing_in' || pending?.relay?.helloAccepted) {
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
        notStarted('check', 'login_cancelled');
      }
    }, CHILD_WATCH_MS);
    deps.track(prepare(mine, p));
  }

  async function prepare(mine: number, p: Pending): Promise<void> {
    const [route, fresh] = await Promise.all([checkRoute(p.scope.scopeId, p.clientId), deps.read(p.scope.scopeId).catch((): RemoveRead => ({ ok: false, code: 'sign_ins_unreadable' }))]);
    if (run !== mine || pending !== p) return;
    if (route !== 'ok') return notStarted('now', route);
    if (!fresh.ok) return notStarted('now', fresh.code);
    // This sign-in must still open the wallet, which must still be a passkey's (never this sign-in's own).
    if (!fresh.viewerActive || !fresh.rootPasskey || fresh.rootKey === fresh.viewerKey) return notStarted('changed', 'sign_ins_changed');
    // A removal already waits, or is in force: said as the chain has it; nothing is asked.
    if (fresh.removal) return finish(fresh.removal.inForce ? { kind: 'too_late', atMs: fresh.removal.atMs, waitMs: fresh.removal.waitMs } : { kind: 'waiting', byViewer: fresh.removal.byViewer, atMs: fresh.removal.atMs, waitMs: fresh.removal.waitMs });
    const salt = randomBytes(SALT_BYTES);
    // The root is the passkey; the nonce's member field names the actor, this sign-in's own identity key.
    const nonce = linkChangeNonce(deps.signer, p.scope.scopeId, RETIRE_ROOT_ACTION, fromHex(fresh.rootKey), fromHex(fresh.viewerKey), fresh.epoch, salt);
    const relayKey = randomBytes(RELAY_KEY_BYTES);
    const readKey = randomBytes(32);
    const relayId = relayIdFor(readKey);
    const params: WindowMessage<'hana:home-retire-params'> = {
      v: 1,
      t: 'hana:home-retire-params',
      signer: deps.signer,
      clientId: p.clientId,
      scopeId: p.scope.scopeId,
      rootKey: fresh.rootKey,
      actorKey: fresh.viewerKey,
      epoch: fresh.epoch,
      salt: Uint8Array.from(salt),
      nonce,
      relayId,
      relayKey: Uint8Array.from(relayKey),
    };
    p.call = { epoch: fresh.epoch, salt, nonce };
    p.relay = { id: relayId, key: relayKey, readKey, params, helloAccepted: false };
  }

  /**
   * An email backup's request (D1046): the same fresh read and the same checks as `prepare`, the route being the
   * scope's own email client, then the code's screens. Nothing is asked of the issuer unless every check passed.
   */
  async function prepareEmail(mine: number, p: Pending): Promise<void> {
    const api = deps.email;
    const [route, fresh] = await Promise.all([checkEmailRoute(p.scope.scopeId), deps.read(p.scope.scopeId).catch((): RemoveRead => ({ ok: false, code: 'sign_ins_unreadable' }))]);
    if (run !== mine || pending !== p) return;
    if (!api || p.address === null) return notStarted('now', 'not_covered');
    if (route !== 'ok') return notStarted('now', route);
    if (!fresh.ok) return notStarted('now', fresh.code);
    if (!fresh.viewerActive || !fresh.rootPasskey || fresh.rootKey === fresh.viewerKey) return notStarted('changed', 'sign_ins_changed');
    if (fresh.removal) return finish(fresh.removal.inForce ? { kind: 'too_late', atMs: fresh.removal.atMs, waitMs: fresh.removal.waitMs } : { kind: 'waiting', byViewer: fresh.removal.byViewer, atMs: fresh.removal.atMs, waitMs: fresh.removal.waitMs });
    const live = deps.session();
    if (!live || live.identity !== p.identity || !live.identity.usable || live.sub !== p.sub || live.email !== p.address) return notStarted('signed_out', 'home_signed_out');
    const salt = randomBytes(SALT_BYTES);
    // The nonce the issuer's token must carry: the root is the passkey, the actor this sign-in's own identity key
    // (the issuer computes the same from the address; a token with any other nonce is never sent).
    const nonce = linkChangeNonce(deps.signer, p.scope.scopeId, RETIRE_ROOT_ACTION, fromHex(fresh.rootKey), fromHex(fresh.viewerKey), fresh.epoch, salt);
    const call = { epoch: fresh.epoch, salt, nonce };
    p.call = call;
    const rootIk = fresh.rootKey;
    const address = p.address;
    const box = d.h('div', { class: 'home-email-step', attrs: { id: 'home-passkey-remove-email' } });
    emailBox = box;
    stage = 'code';
    emailStep = homeEmailStep({
      d,
      root: box,
      isGesture,
      now: () => clock.now(),
      title: HOME_REMOVE_TEXT.confirmTitle,
      intro: HOME_REMOVE_TEXT.checkEmail,
      address,
      // "Start removal" was the press: its confirmation said a code would be sent.
      sendAtOnce: true,
      // The issuer mails this code only to the address Home is signed in as, shown by the sign-in's own token.
      start: (to) => api.startRetire(to, { scopeId: p.scope.scopeId, rootIk, epoch: call.epoch, salt: call.salt }, p.identity.token ?? ''),
      api,
      ids: 'home-passkey-remove-email',
      onToken: (token) => {
        if (run !== mine || pending !== p) return;
        emailStep = null;
        emailBox = null;
        const c = emailTokenClaims(token);
        // This request's own token: its nonce, the scope's own email client (never Home's audience), the env's issuer,
        // unexpired, and the same identity as Home's sign-in (the API checks each again, and the mark of this route).
        if (!c || c.nonce !== call.nonce || c.aud !== `email:${p.scope.scopeId}` || (deps.emailIss !== undefined && c.iss !== deps.emailIss) || c.exp * 1000 <= clock.now()) return notStarted('you', 'email_token_invalid');
        if (c.sub !== p.sub) return notStarted('you', 'home_account_mismatch');
        stage = 'working';
        show();
        deps.track(send(p, mine, token));
      },
      onStop: ({ code }) => {
        if (run !== mine || pending !== p) return;
        // The issuer no longer takes Home's sign-in (its token's 10 minutes are over): the sign-in has ended.
        if (code === 'home_identity_invalid') {
          deps.onSignedOut();
          return notStarted('signed_out', 'home_signed_out');
        }
        // The wallet no longer stands as this page read it (the issuer's one refusal): the ways to sign in changed.
        if (code === 'retire_refused') return notStarted('changed', code);
        notStarted('now', /^[a-z][a-z0-9_]{0,63}$/u.test(code) ? code : 'error');
      },
      onCancel: () => {
        if (run !== mine || pending !== p) return;
        // Nothing was sent to the API: the row is as it was (a code already mailed is simply never used).
        end();
        deps.changed();
      },
    });
    show();
  }

  /** Whether `w` is on this origin at the sign-in child's address. A window whose address can't be read isn't. */
  function childAtLogin(w: Window): boolean {
    try {
      return `${w.location.pathname}${w.location.search}` === LOGIN_CHILD;
    } catch {
      return false;
    }
  }

  function onMessage(e: MessageEvent): boolean {
    const p = pending;
    const r = p?.relay;
    if (!p || !r || r.helloAccepted || child === null || e.source !== child || e.origin !== deps.authOrigin) return false;
    if (!parseWindowMessage(e.data, ['hana:auth-hello'])) return false;
    if (!childAtLogin(child)) return true;
    r.helloAccepted = true;
    try {
      child.postMessage(r.params, deps.authOrigin);
    } catch {
      notStarted('check', 'login_cancelled');
      return true;
    } finally {
      // postMessage cloned it; the page keeps only its own copy of the relay key, for the decrypt.
      r.params.relayKey.fill(0);
    }
    deps.track(awaitToken(p, run));
    return true;
  }

  /** Long-polls the relay for Google's answer, checks the token, then sends the one request (`send`). */
  async function awaitToken(p: Pending, mine: number): Promise<void> {
    const stale = () => run !== mine || pending !== p;
    const r = p.relay;
    const c = p.call;
    if (!r || !c) return;
    const limit = clock.now() + HOME_CANCEL_LOGIN_LIMIT_MS;
    const readKey = base64UrlEncode(r.readKey);
    let value: RelayReadResponse | null = null;
    while (value === null) {
      if (stale()) return;
      if (clock.now() > limit) return notStarted('check', 'login_timeout');
      try {
        value = await deps.relay.readRelay(r.id, readKey, RELAY_WAIT_S);
      } catch (err) {
        if (stale()) return;
        // A slot that is gone or forbidden never recovers (nothing was sent to the API); anything else is the wait itself.
        if (err instanceof ApiError && (err.status === 410 || err.status === 403)) return notStarted('check', 'token_invalid');
        await deps.sleep(1000);
      }
    }
    if (stale()) return;
    clock.sync(value.serverTimeMs);
    closeChild();
    stage = 'working';
    show();
    let token: string;
    try {
      const payload = await decryptRelayPayload(r.key, r.id, value).catch(() => null);
      if (stale()) return;
      if (payload === null) return notStarted('check', 'token_invalid');
      if ('error' in payload) return notStarted('check', payload.error === 'access_denied' ? 'login_cancelled' : 'google_error');
      if (!isRelayToken(payload) || payload.accessToken !== undefined || payload.access !== undefined || payload.caseB !== undefined || payload.as !== undefined || isJsonFormToken(payload.idToken)) {
        return notStarted('you', 'token_invalid');
      }
      const checked = await verifyGoogleIdToken(payload.idToken, { clientId: p.clientId, nonce: c.nonce, nowMs: clock.now(), jwks: deps.jwks }).catch(() => null);
      if (stale()) return;
      if (checked === null) return notStarted('now', 'api_unavailable');
      if (!checked.ok) return notStarted('you', checked.code === 'token_has_pii' ? 'token_has_pii' : 'token_invalid');
      // Google sends no auth_time today even with max_age=0, so its absence is accepted; when present it must be fresh.
      if (checked.token.authTime !== null && checked.token.authTime * 1000 < clock.now() - EXPORT_MAX_AUTH_AGE_MS) return notStarted('check', 'stale_sign_in');
      // The same Google account as Home's sign-in: checked here before anything is sent (the API checks it again).
      if (checked.token.sub !== p.sub) return notStarted('you', 'home_account_mismatch');
      token = payload.idToken;
    } catch {
      if (!stale()) notStarted('now', 'token_invalid');
      return;
    }
    await send(p, mine, token);
  }

  /** The one request, then the chain read again: both pick the screen. It is never sent again by the page. */
  async function send(p: Pending, mine: number, token: string): Promise<void> {
    const c = p.call;
    const live = deps.session();
    if (!c) return;
    if (!live || live.identity !== p.identity || !live.identity.usable || live.sub !== p.sub) return notStarted('signed_out', 'home_signed_out');
    const body = { jwt: token, epoch: c.epoch, salt: Array.from(c.salt), scopeId: p.scope.scopeId };
    let answer: RemoveAnswer;
    try {
      const out = await deps.api.retire(p.identity, body);
      answer = { kind: 'done', sharesRevoked: out.sharesRevoked };
    } catch (err) {
      answer = removeAnswer(err);
      if (answer.kind === 'not_started' && answer.group === 'signed_out') deps.onSignedOut();
    } finally {
      body.jwt = '';
      body.salt.fill(0);
    }
    if (run !== mine) return;
    // Never on the API's word alone: the ways to sign in, read again on both providers, must agree with the result.
    const read = await deps.read(p.scope.scopeId).catch((): RemoveRead => ({ ok: false, code: 'sign_ins_unreadable' }));
    if (run !== mine) return;
    finish(removeChecked(answer, read));
  }

  function panel(s: HomeScope, retireDelayMs: number, i: number, disabled: boolean): HTMLElement {
    const title = (text: string): HTMLElement => d.h('h3', { class: 'home-sign-in-cancel-title', attrs: { id: 'home-passkey-remove-title', tabindex: '-1' } }, text);
    // The code's screens carry their own title (home-email.ts): the group is named by it while they are up.
    const labelId = stage === 'code' ? 'home-passkey-remove-email-title' : 'home-passkey-remove-title';
    const box = (tone: 'info' | 'success' | 'warning', ...children: Child[]): HTMLElement =>
      alert(d, tone, { tag: 'div', class: 'home-sign-in-cancel', attrs: { id: 'home-passkey-remove', role: 'group', 'aria-labelledby': labelId, 'data-stage': stage ?? 'none', ...(outcome ? { 'data-outcome': outcome.kind } : {}) } }, ...children);
    const code = (c: string): HTMLElement => d.h('p', { class: 'code muted' }, supportCode(c));
    const back = (): HTMLButtonElement =>
      button(CANCEL_TEXT.back, 'home-passkey-remove-back', () => {
        // Nothing was sent: the child closes (if one opened) and the row is as it was.
        end();
        deps.changed();
        focus(`home-passkey-remove-open-${i}`);
      });
    const close = (): HTMLButtonElement =>
      button(CANCEL_TEXT.close, 'home-passkey-remove-close', () => {
        // A result the list doesn't show yet (a removal now waiting, or in force): the section reads again.
        const reread = outcome?.kind === 'done' || outcome?.kind === 'waiting' || outcome?.kind === 'too_late';
        end();
        if (reread) deps.showAgain();
        else {
          deps.changed();
          focus(`home-passkey-remove-open-${i}`);
        }
      });
    if (stage === null || scope?.scopeId !== s.scopeId) {
      return d.h('div', { class: 'home-sign-in-keep' }, button(HOME_REMOVE_TEXT.button, `home-passkey-remove-open-${i}`, () => ask(s, retireDelayMs, i), { disabled }));
    }
    switch (stage) {
      case 'confirm':
        return box(
          'warning',
          title(HOME_REMOVE_TEXT.confirmTitle),
          d.h('p', { attrs: { id: 'home-passkey-remove-takes' } }, removeTakesText(waitMs)),
          d.h('p', { attrs: { id: 'home-passkey-remove-money' } }, HOME_REMOVE_TEXT.money),
          d.h('p', { class: 'muted', attrs: { id: 'home-passkey-remove-check' } }, deps.session()?.email !== undefined ? HOME_REMOVE_TEXT.checkEmail : HOME_REMOVE_TEXT.checkGoogle),
          d.h('div', { class: 'actions start' }, button(HOME_REMOVE_TEXT.start, 'home-passkey-remove-go', go, { kind: 'danger' }), back()),
        );
      case 'signing_in':
        return box('warning', title(CANCEL_TEXT.signInTitle), d.h('p', {}, CANCEL_TEXT.signInHint), d.h('div', { class: 'actions start' }, back()));
      case 'code':
        // The code's own screens (its title, the field, Resend, Cancel), in the row's box.
        return box('warning', emailBox);
      case 'checking':
      case 'working':
        return box('info', title(HOME_REMOVE_TEXT.starting), d.h('p', { class: 'muted', attrs: { role: 'status' } }, CANCEL_TEXT.working));
      case 'result': {
        const o = outcome as RemoveOutcome;
        switch (o.kind) {
          case 'done':
            return box(
              'success',
              title(HOME_REMOVE_TEXT.startedTitle),
              d.h('p', { attrs: { id: 'home-passkey-remove-date' } }, `${HOME_REMOVE_TEXT.stopsStart}${deps.date(o.atMs, o.waitMs)}${HOME_REMOVE_TEXT.stopsEnd}`),
              d.h('p', { attrs: { id: 'home-passkey-remove-devices' } }, o.sharesRevoked ? CANCEL_TEXT.devices : CANCEL_TEXT.devicesStay),
              d.h('div', { class: 'actions start' }, close()),
            );
          case 'waiting':
            return box('warning', title(`${o.byViewer ? HOME_REMOVE_TEXT.youAskedStart : HOME_REMOVE_TEXT.otherAskedStart}${deps.date(o.atMs, o.waitMs)}${HOME_REMOVE_TEXT.askedEnd}`), d.h('div', { class: 'actions start' }, close()));
          case 'too_late':
            return box('warning', title(`${HOME_REMOVE_TEXT.tooLateStart}${deps.date(o.atMs, o.waitMs)}`), d.h('div', { class: 'actions start' }, close()));
          case 'not_started':
            return box('warning', title(HOME_REMOVE_TEXT.notStartedTitle), ...removeReason(o.group, o.code, byGoogle).map((t) => d.h('p', {}, t)), code(o.code), d.h('div', { class: 'actions start' }, close()));
          case 'unknown':
            return box(
              'warning',
              title(HOME_REMOVE_TEXT.unknownTitle),
              d.h('p', {}, HOME_REMOVE_TEXT.unknown),
              code(o.code),
              d.h(
                'div',
                { class: 'actions start' },
                button(CANCEL_TEXT.showAgain, 'home-passkey-remove-again', () => {
                  end();
                  deps.showAgain();
                }),
                close(),
              ),
            );
        }
      }
    }
  }

  function ask(s: HomeScope, retireDelayMs: number, i: number): void {
    // One at a time: nothing starts while a sign-in or a request of this flow is under way.
    if (stage === 'signing_in' || stage === 'checking' || stage === 'code' || stage === 'working') return;
    end();
    scope = s;
    waitMs = retireDelayMs;
    void i;
    stage = 'confirm';
    show();
  }

  return {
    get stage() {
      return stage;
    },
    get scopeId() {
      return scope?.scopeId ?? null;
    },
    get outcome() {
      return outcome;
    },
    get childName() {
      return childName;
    },
    clientFor,
    emailFor,
    ask,
    panel,
    onMessage,
    leave() {
      // A request in flight runs on: its outcome is shown when the user comes back.
      if (stage === 'working') return;
      end();
    },
    drop() {
      end();
    },
  };
}
