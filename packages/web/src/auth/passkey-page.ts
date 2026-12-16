// The sign-in window's passkey step (docs/passkey-spec.md "Piece 6", 6.3 and 6.4 "The sign-in window", PR 6-2; the
// Tech Lead's answers D1028; the words W1 to W35, D1027; two buttons from the start, D1083). It runs inside /login,
// reached from the chooser's "Sign in with a passkey" or "Create a passkey" without a navigation, so the click that
// opens the device's sheet is the chooser's own click and no state is lost. login-page.ts builds it; nothing else does.
//
//   Sign in (A, B): one click, one device prompt (an ordinary proof's challenge). The answer is relayed at once to the
//     login's own slot, encrypted under the relay key exactly as a Google token travels; the vault checks it.
//   Sign up (C): "Create a passkey", on the chooser (D1083) or after "No passkey here?" (a closed or empty sheet):
//     `create()` with `excludeCredentials` (the passkeys this browser made here, passkey-store.ts), the key read and
//     saved, then "Passkey created" and Continue: one more prompt, the registering proof's, relayed as above.
//   The vault's word (6-1, D1033): `passkey_check` before anything is sent (not ready, not checked, removed, a removal
//     waiting), answered here in the next slot (another answer, `keep`, or `{error}`), at most three times; `leave`
//     with nothing to show closes the window at the chain step (D990), as every sign-in's does. Any other notice (a
//     banner to show, the vault's last word) is handed to the email step's follow-up mode (/login/email), which shows
//     them for every sign-in: the notice already read goes with it (a slot is read once).
//   A waiting removal (piece 6-5, spec 6.5, D1027): D1017's line 6 (or F, when the passkey itself asked) with "Keep
//     this passkey" (one more prompt over the `cancel-retire-root` nonce), "Remove that sign-in" (one more prompt over
//     the `unlink` nonce for the sign-in that asked, only when the vault offers it) and Continue (sign in, the removal
//     left waiting). The answer goes to the vault, which checks it, relays it and says what became of it
//     (`passkey_removal`): "Removal stopped" (E), "Sign-in removed." (W28), or the removal set's failure lines (G to
//     O); Close then goes on signing in, except after "Too late" (L), which ends the sign-in.
//   Piece 6-4: a `leave` that offers the later backup (passkey-spec.md 6.3 E) is handed over too, when this browser is
//     due to show it (backup-offer.ts); the follow-up mode shows the offer, the new sign-in's step and the passkey's
//     `link_account` prompt.
//   Before anything is relayed, "Use another way" is back at the chooser (the login's slot is still unused). Once an
//     answer was relayed, the slot is spent: after a `passkey_check` (W21's screen) "Use another way" answers
//     `{choice: 'other'}` and the chooser comes back with Google and email only, on the switch leg (core
//     `passkeySwitchLeg`, D1035, the Tech Lead's decision): a fresh sign-in by that method with a first slot and a
//     follow-up key of its own, which only this window and the vault can name. Closing the window ends the sign-in as
//     any close does (D347).
//
// SECURITY: the relay key and the follow-up key live in memory only here (the login's stored entry is taken, single
// use, at the first relay, and is stored again only to hand the follow-up mode over). An answer is a credential while
// fresh: never logged, dropped once written. The window builds every challenge itself (passkey-device.ts).
import {
  ApiError,
  type FollowNotice,
  type PasskeyRemovalAction,
  type PasskeyRemovalChange,
  passkeyRemovalFailure,
  type RelayPasskeyAnswer,
  type RelayPayload,
  type RelayReadResponse,
  base64UrlDecode,
  base64UrlEncode,
  decryptRelayValue,
  encryptRelayPayload,
  followSlot,
  isFollowNotice,
  randomBytes,
} from '@hana-id/core';
import { BRAND } from '@hana-id/brand';
import type { AuthApi } from './api.ts';
import { type Child, type Dom, appWords, supportCode } from './dom.ts';
import { APP_IN_LINE } from './app-name.ts';
import { CHANGE_TEXT, kindName } from './change-text.ts';
import { backupOfferDue, readBackupSeen } from './backup-offer.ts';
import { BACKUP_TEXT } from './backup-text.ts';
import { REMOVAL_TEXT, removalDate } from './removal-words.ts';
import { LEAVE_TEXT } from './leave-text.ts';
import { type TakenLogin, fitRelayTimings, zeroTaken } from './login-storage.ts';
import {
  type DeviceRefusal,
  type MadePasskey,
  type PasskeyCredentials,
  type PasskeySession,
  createOptions,
  deviceErrorCode,
  deviceRefusal,
  getOptions,
  madeDeviceBound,
  madePasskey,
  promptTimeout,
  registeringChallengeFor,
  relayAnswer,
  removalChallenge,
  signInChallenge,
} from './passkey-device.ts';
import { readSavedPasskeys, savePasskey, savedPasskey } from './passkey-store.ts';
import type { PageWindow } from './page-window.ts';
import { BTN, alert } from './ui.ts';
import type { VaultSignals } from './vault-signal.ts';

/**
 * Every line the passkey step shows, as the Tech Lead chose them (D1027: W1 to W35; reused lines from D1009, D1017,
 * D1023 and the existing window). Nothing else is drawn in words.
 */
export const PASSKEY_TEXT = Object.freeze({
  /** W1: the chooser's sign-in button (window and Home; D1083, was "Continue with a passkey"). */
  button: 'Sign in with a passkey',
  /** W2: under "Signing in" while the device's sheet is up. */
  useYours: 'Use your passkey.',
  /** W3, W4: after a closed sheet or no passkey here. */
  noneHeading: 'No passkey here?',
  noneText: 'Try again, or create a new one.',
  /** W5. */
  anotherWay: 'Use another way',
  /** W6, W7: on the chooser beside W1 (D1083), and after W3. */
  create: 'Create a passkey',
  createNote: 'This makes a new, empty wallet.',
  /** W8: `excludeCredentials` refused a second passkey. */
  exists: 'This device already has a passkey here. Use it to sign in.',
  /** W9, W10. */
  createdHeading: 'Passkey created',
  createdText: 'Confirm once more to finish.',
  /** W11. */
  continue: REMOVAL_TEXT.continue,
  /** W20, W21. */
  notReady: 'This passkey isn’t ready yet.',
  notReadyElsewhere: 'Try again in a minute. Just made it on another device? Finish there first.',
  /** W22 (the existing Google and email form), as one line under "Signing in". */
  unchecked: `${BRAND.company} couldn’t check your passkey. Try again.`,
  /** W23: no WebAuthn in this browser (the chooser's muted line instead of the button). */
  noWebAuthn: 'Passkeys don’t work in this browser.',
  /** W25; its second sentence alone under "Sign-in stopped" for a `SecurityError` (6.3 F). */
  cantMake: 'This device can’t make a passkey. Use another way.',
  cantMakeSecond: 'Use another way.',
  // Reused, already chosen (6.13 "Reused"; D1017 as changed by D1027; D1023).
  signingIn: 'Signing in',
  tryAgain: 'Try again',
  stopped: 'Sign-in stopped',
  /** D1017 line 7: a removal in force, not yet recorded. */
  removedNow: 'This passkey no longer works here',
  /** D1017 line 8 and D1023: recorded; the date follows (core removal-text.ts). */
  removedOnStart: 'Passkey removed on ',
  /** The decided "move your money" line (D1005 S2, D1023). */
  removedMoney: 'Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.',
  /** D1017 line 6 as changed by D1027; the date follows. */
  waitingStart: REMOVAL_TEXT.waitingStart,
  waitingEnd: REMOVAL_TEXT.waitingEnd,
  // Piece 6-5, the removal's screens: D1017's buttons, and the removal flow's set A to P (D1027; docs/passkey-spec.md
  // section 6, "The removal flow's words"), with the lines it reuses from D881 (change-text.ts).
  /** D1017 line 4. */
  keep: REMOVAL_TEXT.keep,
  /** D1017 line 5. */
  removeAsker: 'Remove that sign-in',
  /** F: the passkey itself asked (the date follows). */
  askedSelfStart: REMOVAL_TEXT.askedSelfStart,
  /** C: while a stop is sent (with D881's "This takes a few seconds…"). */
  stopping: REMOVAL_TEXT.stopping,
  /** E, then D881's devices line. */
  stoppedTitle: REMOVAL_TEXT.stoppedTitle,
  stillWorks: REMOVAL_TEXT.stillWorks,
  /** G: a stop that failed, and the line it always adds while the removal waits (the date follows). */
  notStoppedTitle: REMOVAL_TEXT.notStoppedTitle,
  stillStopsStart: REMOVAL_TEXT.stillStopsStart,
  /** H (D881's words). */
  notYou: REMOVAL_TEXT.notYou,
  /** J. */
  nothingToStop: REMOVAL_TEXT.nothingToStop,
  /** L (the date follows; no full stop, as chosen). */
  tooLateStart: REMOVAL_TEXT.tooLateStart,
  /** N (D881's words). */
  busy: REMOVAL_TEXT.busy,
  /** O: its title and line for a stop. */
  unknownTitle: REMOVAL_TEXT.unknownTitle,
  unknownStopped: REMOVAL_TEXT.unknownStopped,
  /** W28, then the decided backup line (D1017 line 1, S2). */
  signInRemoved: 'Sign-in removed.',
  backupMoney: 'Removing this sign-in won’t make this wallet safe. If someone else may have used it, move your money to a new wallet.',
  /** D881's button on a change's result. */
  close: REMOVAL_TEXT.close,
  // The window's existing wait and stop lines (email-page.ts, callback-page.ts).
  finishing: 'Finishing sign-in…',
  cantFinish: 'This sign-in can’t be finished any more. Start again from the app.',
  closeWindow: 'You can close this window.',
});

/**
 * The step reads the vault's notices no longer than this after the login's entry was stored (when the window took the
 * vault's message), as the email step's FOLLOW_LIMIT_MS counts from the same entry's time.
 */
export const PASSKEY_FOLLOW_LIMIT_MS = 10 * 60_000;
/** A notice read's long-poll, in seconds (the email step's plain wait). */
const READ_WAIT_S = 25;

export type PasskeyStage =
  /** The device's sheet is up (create or get). */
  | 'prompting'
  /** "No passkey here?" (before anything was relayed). */
  | 'none'
  | 'exists'
  | 'cant_make'
  | 'created'
  /** Piece 6-4 (D1038): the backup offered between Create and Continue, or its "Backup added." (W17). */
  | 'signup_offer'
  | 'backup_added'
  /** Piece 6-4: the email step for the sign-up's backup took over (this window navigates, or the email step shows). */
  | 'to_backup'
  /** An answer is being written, or the vault's next notice awaited. */
  | 'relaying'
  | 'following'
  /** A `passkey_check` screen. */
  | 'check'
  /** Piece 6-5: what became of a change to a waiting removal (`passkey_removal`). */
  | 'removal'
  /** The window let go (`leave`) or handed over to /login/email. */
  | 'left'
  | 'handed'
  /** D1035: "Use another way" after a check: the vault was told (`{choice: 'other'}`), Google or email go on. */
  | 'switched'
  | 'stopped';

export interface PasskeyStepDeps {
  d: Dom;
  win: PageWindow;
  api: AuthApi;
  credentials: PasskeyCredentials;
  /** The auth origin's `localStorage` (passkey-store.ts), or null where it can't be used. */
  saved: Storage | null;
  /** The env's passkey domain (`HanaEnv.passkey.rpId`, the auth origin's exact host). */
  rpId: string;
  session: PasskeySession;
  /** The login's first slot (its relay id). */
  relayId: string;
  /**
   * The follow-up channel's key (a copy this step owns and zeroes); null where the login's entry holds it (the step
   * resumed on /login/email: it comes with the entry at the first relay).
   */
  followKey: Uint8Array | null;
  /** Takes the login's stored entry (single use): its relay key and the window's timings so far. */
  takeEntry(): TakenLogin | null;
  /** Who is asking (the chooser's header and shared-wallet line), for each screen. */
  header(): Child[];
  /** The app's name as shown (`shownAppName`), for the removal's advice lines; empty when it isn't shown. */
  appName: string;
  signals: VaultSignals;
  /** "Use another way" before anything was relayed: the chooser again. Absent (the step resumed on /login/email): no such button. */
  back?(): void;
  /**
   * Hands the follow-up mode to /login/email: stores the login's entry (with `next` and the notice read there) and the
   * email context, then navigates. False when the browser refused the storage (the caller has shown why).
   */
  handOff(o: { relayKey: Uint8Array; followKey: Uint8Array; next: number; ahead: RelayReadResponse }): boolean;
  /**
   * D1035 (the Tech Lead, 2026-12-11): "Use another way" after a `passkey_check` (W21's screen). Called once the vault
   * was told (`{choice: 'other'}` after the notice in `atSlot`): the sign-in goes on by Google or email on its switch leg
   * (core `passkeySwitchLeg`), from the chooser. The keys are this step's copies, zeroed when it returns. False when the
   * browser refused the storage (the caller has shown why).
   */
  other?(o: { relayKey: Uint8Array; followKey: Uint8Array; atSlot: number }): boolean;
  /**
   * Piece 6-4 (D1038): the backup at sign-up may be offered (auth-params `signupBackup`, email among the methods).
   * `toBackup` then takes the person to the email step for it (the sign-up's passkey kept in the email context): false
   * when the browser refused the storage (the caller has shown why).
   */
  signupBackup?: boolean;
  toBackup?(made: MadePasskey, deviceBound: boolean): boolean;
  /**
   * Piece 6-4: the step resumed on /login/email after the backup's email step: the passkey made on /login, and the
   * backup's token (null: the person cancelled the email step, so the sign-up goes on without one).
   */
  resume?: { made: MadePasskey; deviceBound: boolean; backup: string | null };
  now: () => number;
  perfNow: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  /** The login entry's time (`createdAt`, stored when the window took the vault's message), for the follow-up limit. */
  startedAt: number;
}

export interface PasskeyStep {
  readonly stage: PasskeyStage;
  /** The last problem's code (tests and the window's report), or null. */
  readonly code: string | null;
  /** Resolves each time the step settles on a screen that waits for the person, or ends. */
  settled(): Promise<PasskeyStage>;
  /** The chooser's "Sign in with a passkey" (W1): the device's sheet for a sign-in, at once (in the click). */
  signIn(): void;
  /**
   * The chooser's "Create a passkey" (W6, D1083): the device's create sheet, at once (in the click), with
   * `excludeCredentials` as after W3.
   */
  create(): void;
  /**
   * Piece 6-4: back from the email step for the sign-up's backup (again, after the vault refused one): its token, or
   * null (cancelled: the sign-up goes on without a backup).
   */
  backupDone(token: string | null): void;
}


export function startPasskeyStep(deps: PasskeyStepDeps): PasskeyStep {
  const { d, api, credentials } = deps;
  let stage: PasskeyStage = 'prompting';
  let code: string | null = null;
  let waiters: ((s: PasskeyStage) => void)[] = [];
  const settle = (s: PasskeyStage) => {
    stage = s;
    const w = waiters;
    waiters = [];
    for (const f of w) f(s);
  };
  /** The keys once the first answer was relayed (memory only); null before, and after the step ends or hands over. */
  let keys: { relayKey: Uint8Array; followKey: Uint8Array } | null = null;
  /** The device's sheets so far (pk_test_ timings: `passkeyPrompt`), until the first relay. */
  let promptMs = 0;
  /** The progress signal `passkey` was sent (once is enough: the vault takes it once). */
  let toldVault = false;
  /** The credential id of the last answer relayed (base64url): the "not ready yet" Continue looks for its saved key. */
  let lastId: string | null = null;
  /** The notice now answered (its slot), while a `passkey_check` waits for this window. */
  let answering: { slot: number; n: Extract<FollowNotice, { t: 'passkey_check' }> } | null = null;
  /** Piece 6-5: the change sent to the vault, while its outcome is awaited and shown. */
  let change: { action: PasskeyRemovalAction; offered: PasskeyRemovalChange; effectiveAtMs: number; waitMs: number | undefined } | null = null;
  let ended = false;
  /** Piece 6-4: the sign-up's passkey and its backup's token (memory only), sent with the registering answer. */
  let signup: { made: MadePasskey; deviceBound: boolean } | null = deps.resume ? { made: deps.resume.made, deviceBound: deps.resume.deviceBound } : null;
  let backup: string | null = deps.resume?.backup ?? null;

  const relayed = () => keys !== null;

  const panel = (heading: string, ...children: Child[]): HTMLElement => d.h('section', { class: 'panel passkey-step' }, d.h('h1', {}, heading), ...deps.header(), ...children);
  const button = (id: string, label: string, kind: 'primary' | 'secondary' | 'ghost' | 'danger', onClick: () => void): HTMLButtonElement => {
    const b = d.h('button', { class: `${kind === 'primary' ? 'primary ' : ''}${BTN[kind]} jp-btn-lg`, attrs: { type: 'button', id } }, label) as HTMLButtonElement;
    b.addEventListener('click', () => {
      for (const other of Array.from(d.doc.querySelectorAll('.passkey-step button'))) other.setAttribute('disabled', '');
      onClick();
    });
    return b;
  };
  const actions = (...buttons: (HTMLElement | null)[]): HTMLElement => d.h('div', { class: 'actions stack' }, ...buttons);
  const muted = (text: string, id?: string): HTMLElement => d.h('p', { class: 'muted', ...(id ? { attrs: { id } } : {}) }, text);
  const reportCode = (c: string | null): HTMLElement | null => (c ? d.h('p', { class: 'code' }, supportCode(c)) : null);

  /** The device's sheet is up: "Signing in", "Use your passkey." (W2). */
  function showPrompting(): void {
    d.show(panel(PASSKEY_TEXT.signingIn, muted(PASSKEY_TEXT.useYours, 'passkey-prompt')));
    settle('prompting');
  }

  function tellVault(): void {
    if (toldVault) return;
    toldVault = true;
    deps.signals.post('passkey');
  }

  /**
   * One device call, from a click: the sheet's time is counted (pk_test_ timings), and the outcome or the refusal
   * handed on. The call starts before anything else is drawn, so it stays inside the click's user activation.
   */
  function ask(call: 'get' | 'create', run: () => Promise<Credential | null>, onAnswer: (c: Credential | null) => void, onRefused: (why: DeviceRefusal, errCode: string) => void): void {
    const started = deps.perfNow();
    let p: Promise<Credential | null>;
    try {
      p = run();
    } catch (e) {
      p = Promise.reject(e);
    }
    tellVault();
    showPrompting();
    void p.then(
      (c) => {
        if (!relayed()) promptMs += Math.max(0, deps.perfNow() - started);
        if (!ended) onAnswer(c);
      },
      (e: unknown) => {
        if (!relayed()) promptMs += Math.max(0, deps.perfNow() - started);
        if (!ended) onRefused(deviceRefusal(e, call), deviceErrorCode(e));
      },
    );
  }

  // ---- sign in ----

  /** An ordinary prompt: any passkey this device holds for the domain. */
  /** The sheet's wait (passkey-device.ts `promptTimeout`), or null after stopping: the proof's time is gone. */
  function sheetTimeout(): number | null {
    const t = promptTimeout(deps.session.passkeyExpiresAtMs, deps.now());
    if (t === null) stop('passkey_expired');
    return t;
  }

  function promptSignIn(): void {
    const timeout = sheetTimeout();
    if (timeout === null) return;
    let challenge: Uint8Array;
    try {
      challenge = signInChallenge(deps.session);
    } catch {
      return stop('passkey_challenge');
    }
    ask(
      'get',
      () => credentials.get(getOptions({ rpId: deps.rpId, challenge, timeout })),
      (c) => {
        const a = relayAnswer(c, null);
        if (!a) return refusedGet('failed', 'webauthn_answer');
        void send(a);
      },
      refusedGet,
    );
  }

  /** A registering prompt: the passkey this window made (or saved), whose challenge names its id and key. */
  function promptRegistering(made: MadePasskey, onCancel: () => void): void {
    const timeout = sheetTimeout();
    if (timeout === null) return;
    let challenge: Uint8Array;
    try {
      challenge = registeringChallengeFor(deps.session, made);
    } catch {
      return stop('passkey_challenge');
    }
    ask(
      'get',
      () => credentials.get(getOptions({ rpId: deps.rpId, challenge, timeout, allow: made.id })),
      (c) => {
        const a = relayAnswer(c, made);
        if (!a) {
          code = 'webauthn_answer';
          return onCancel();
        }
        void send(a);
      },
      (why, errCode) => {
        code = errCode;
        if (why === 'security') return stopSecurity(errCode);
        onCancel();
      },
    );
  }

  function refusedGet(why: DeviceRefusal, errCode: string): void {
    code = errCode;
    if (why === 'security') return stopSecurity(errCode);
    // After an answer was relayed the screen of the notice being answered comes back (its own way on); before, the
    // person may try again, make a passkey, or use another way.
    if (answering) return showCheck(answering.n, answering.slot);
    showNone();
  }

  /** W3, W4: Try again, Create a passkey (W6, with W7 beside it), Use another way (W5). Before any relay only. */
  function showNone(): void {
    d.show(
      panel(
        PASSKEY_TEXT.noneHeading,
        d.h('p', { attrs: { id: 'passkey-none' } }, PASSKEY_TEXT.noneText),
        actions(
          button('passkey-again', PASSKEY_TEXT.tryAgain, 'primary', promptSignIn),
          button('passkey-create', PASSKEY_TEXT.create, 'secondary', promptCreate),
          // W7 beside W6, so the warning costs no click.
          muted(PASSKEY_TEXT.createNote, 'passkey-create-note'),
          deps.back ? button('passkey-other', PASSKEY_TEXT.anotherWay, 'ghost', () => deps.back?.()) : null,
        ),
      ),
    );
    settle('none');
  }

  // ---- sign up ----

  function promptCreate(): void {
    const timeout = sheetTimeout();
    if (timeout === null) return;
    const exclude = readSavedPasskeys(deps.saved).map((p) => base64UrlDecode(p.id));
    const userHandle = randomBytes(32);
    const challenge = randomBytes(32);
    ask(
      'create',
      () => credentials.create(createOptions({ rpId: deps.rpId, excludeIds: exclude, userHandle, challenge, now: new Date(deps.now()), timeout })),
      (c) => {
        userHandle.fill(0);
        const made = madePasskey(c);
        if (!made) {
          code = 'webauthn_no_key';
          return showCantMake();
        }
        // Public values only; a refused storage costs only the "not ready yet" Continue and the guard.
        savePasskey(deps.saved, made);
        // Piece 6-4 (D1038): the backup at sign-up, between Create and Continue, where it is offered.
        if (deps.signupBackup && deps.toBackup) {
          signup = { made, deviceBound: madeDeviceBound(c) };
          return showSignupOffer();
        }
        showCreated(made);
      },
      (why, errCode) => {
        userHandle.fill(0);
        code = errCode;
        if (why === 'security') return stopSecurity(errCode);
        if (why === 'exists') return showExists();
        if (why === 'unsupported') return showCantMake();
        showNone();
      },
    );
  }

  /** W9, W10, Continue (W11): the registering prompt. A closed sheet comes back here (the passkey exists). */
  function showCreated(made: MadePasskey): void {
    d.show(panel(PASSKEY_TEXT.createdHeading, d.h('p', { attrs: { id: 'passkey-created' } }, PASSKEY_TEXT.createdText), actions(button('passkey-continue', PASSKEY_TEXT.continue, 'primary', () => promptRegistering(made, () => showCreated(made))))));
    settle('created');
  }

  // ---- piece 6-4: the backup at sign-up (D1038; spec 6.3 D, email only: the Tech Lead, 2026-12-11) ----

  /**
   * "Add a backup?" (W12 as a question, D1084) with W13 (W14 for a passkey that stays on its device), "Add email as
   * backup" and "Not now" (W15). Also after
   * the vault refused a backup: then W19 for an address that has a wallet or is in an account, else the refusal's code.
   */
  function showSignupOffer(refused: string | null = null): void {
    const s = signup as { made: MadePasskey; deviceBound: boolean };
    const taken = refused === 'has_wallet' || refused === 'already_linked';
    d.show(
      panel(
        BACKUP_TEXT.offerHeading,
        taken
          ? alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'signup-backup-taken' } }, BACKUP_TEXT.taken('email'))
          : d.h('p', { attrs: { id: 'signup-backup-body' } }, s.deviceBound ? BACKUP_TEXT.bodyDeviceBound : BACKUP_TEXT.body),
        refused && !taken ? reportCode(refused) : null,
        actions(
          button('signup-backup-email', BACKUP_TEXT.offerEmail, 'primary', () => {
            if (!(deps.toBackup as (m: MadePasskey, b: boolean) => boolean)(s.made, s.deviceBound)) {
              ended = true;
              settle('stopped');
              return;
            }
            settle('to_backup');
          }),
          button('signup-backup-not-now', BACKUP_TEXT.notNow, 'ghost', () => {
            backup = null;
            showCreated(s.made);
          }),
        ),
      ),
    );
    settle('signup_offer');
  }

  /** "Backup added." (W17), W10, Continue (W11): the registering prompt, the backup's token with its answer. */
  function showBackupAdded(made: MadePasskey): void {
    d.show(panel(BACKUP_TEXT.added, d.h('p', { attrs: { id: 'passkey-created' } }, PASSKEY_TEXT.createdText), actions(button('passkey-continue', PASSKEY_TEXT.continue, 'primary', () => promptRegistering(made, () => showBackupAdded(made))))));
    settle('backup_added');
  }

  /** Back from the email step: with a token, "Backup added."; without, the sign-up's own Continue (W9, W10). */
  function backupDone(token: string | null): void {
    const s = signup;
    if (!s || ended) return;
    backup = token;
    if (token) showBackupAdded(s.made);
    else showCreated(s.made);
  }

  /**
   * W8, with W1's "Sign in with a passkey" (D1083, was Try again): a sign-in with the passkey this device already has;
   * and Use another way (W5), back at the chooser (nothing was relayed: a create is always before the first relay).
   */
  function showExists(): void {
    d.show(
      panel(
        PASSKEY_TEXT.signingIn,
        d.h('p', { attrs: { id: 'passkey-exists' } }, PASSKEY_TEXT.exists),
        actions(button('passkey-again', PASSKEY_TEXT.button, 'primary', promptSignIn), deps.back ? button('passkey-other', PASSKEY_TEXT.anotherWay, 'ghost', () => deps.back?.()) : null),
      ),
    );
    settle('exists');
  }

  /** W25, with Use another way. */
  function showCantMake(): void {
    d.show(panel(PASSKEY_TEXT.signingIn, d.h('p', { attrs: { id: 'passkey-cant-make' } }, PASSKEY_TEXT.cantMake), deps.back ? actions(button('passkey-other', PASSKEY_TEXT.anotherWay, 'primary', () => deps.back?.())) : null));
    settle('cant_make');
  }

  /**
   * The page's domain isn't allowed (`SecurityError`, a set-up fault): "Sign-in stopped" with W25's second sentence,
   * the error's code only as the window's report. Before any relay, Use another way; after, the sign-in ends.
   */
  function stopSecurity(errCode: string): void {
    code = errCode;
    const way = relayed() || !deps.back ? null : actions(button('passkey-other', PASSKEY_TEXT.anotherWay, 'primary', () => deps.back?.()));
    d.show(d.h('section', { class: 'panel error passkey-step', attrs: { role: 'alert' } }, d.h('h1', {}, PASSKEY_TEXT.stopped), d.h('p', { attrs: { id: 'passkey-security' } }, PASSKEY_TEXT.cantMakeSecond), reportCode(errCode), way));
    if (answering) void endWith('passkey_unavailable');
    settle('stopped');
  }

  /** A fault in this window itself (a challenge it couldn't build): the sign-in stops here. */
  function stop(c: string): void {
    code = c;
    ended = true;
    d.show(d.h('section', { class: 'panel error passkey-step', attrs: { role: 'alert' } }, d.h('h1', {}, PASSKEY_TEXT.stopped), d.h('p', {}, PASSKEY_TEXT.cantFinish), reportCode(c)));
    if (answering) void endWith('passkey_unavailable');
    dropKeys();
    settle('stopped');
  }

  // ---- the relay ----

  function dropKeys(): void {
    if (keys) {
      keys.relayKey.fill(0);
      keys.followKey.fill(0);
    }
    keys = null;
    deps.followKey?.fill(0);
  }

  function busy(): void {
    d.show(panel(PASSKEY_TEXT.signingIn, muted(PASSKEY_TEXT.finishing, 'passkey-finishing')));
  }

  /** Writes an answer: the first to the login's own slot, a later one to the slot after the notice it answers. */
  async function send(a: RelayPasskeyAnswer): Promise<void> {
    lastId = a.id;
    busy();
    settle('relaying');
    if (!keys) {
      const taken = deps.takeEntry();
      if (!taken) {
        ended = true;
        d.show(d.h('section', { class: 'panel error passkey-step', attrs: { role: 'alert' } }, d.h('h1', {}, PASSKEY_TEXT.stopped), d.h('p', {}, 'This sign-in has expired or was already used. Start again from the app.'), reportCode('login_timeout')));
        dropKeys();
        settle('stopped');
        return;
      }
      const timings = taken.timings ? fitRelayTimings({ ...taken.timings, passkeyPrompt: Math.round(promptMs) }) : null;
      let payload: RelayPayload | null = { passkey: a, ...(backup !== null && a.form === 'registering' ? { backup } : {}), ...(timings ? { timings } : {}) };
      try {
        const value = await encryptRelayPayload(taken.relayKey, deps.relayId, payload);
        payload = null;
        await api.writeRelay(deps.relayId, value);
      } catch (err) {
        payload = null;
        zeroTaken(taken);
        return cantFinish(err);
      }
      const followKey = deps.followKey ?? taken.followKey;
      if (!followKey) {
        zeroTaken(taken);
        return stop('login_timeout');
      }
      keys = { relayKey: Uint8Array.from(taken.relayKey), followKey: Uint8Array.from(followKey) };
      zeroTaken(taken);
      return readNotice(2);
    }
    const at = answering;
    if (!at) return;
    answering = null;
    const ok = await answer(at.slot, { passkey: a, ...(backup !== null && a.form === 'registering' ? { backup } : {}) });
    if (ok) await readNotice(at.slot + 2);
  }

  /** Writes `payload` into the slot after the notice in `slot`. False (with the screen said) when it couldn't be written. */
  async function answer(slot: number, payload: RelayPayload): Promise<boolean> {
    const k = keys;
    if (!k) return false;
    const { id } = followSlot(k.followKey, slot + 1);
    try {
      await api.writeRelay(id, await encryptRelayPayload(k.relayKey, id, payload));
      return true;
    } catch (err) {
      cantFinish(err);
      return false;
    }
  }

  /**
   * The window's own `{error}` answer to the notice it is on (`slot`, or the `passkey_check` being answered): the vault
   * ends the sign-in (`login_cancelled`).
   */
  async function endWith(reason: string, slot?: number): Promise<void> {
    const at = slot ?? answering?.slot;
    answering = null;
    if (at === undefined || !keys) return;
    const k = keys;
    const { id } = followSlot(k.followKey, at + 1);
    try {
      await api.writeRelay(id, await encryptRelayPayload(k.relayKey, id, { error: reason }));
    } catch {
      // The vault ends the sign-in at its own limit, or when the window closes.
    }
    dropKeys();
  }

  function cantFinish(err: unknown): void {
    ended = true;
    const used = err instanceof ApiError && err.code === 'relay_used';
    code = err instanceof ApiError ? err.code : 'api_unavailable';
    d.show(
      d.h(
        'section',
        { class: 'panel error passkey-step', attrs: { role: 'alert' } },
        d.h('h1', {}, 'Sign-in couldn’t finish'),
        d.h('p', {}, used ? 'This sign-in was already completed. Close this window.' : `${BRAND.company} couldn’t be reached to finish the sign-in. Close this window and try again from the app.`),
        reportCode(code),
      ),
    );
    dropKeys();
    settle('stopped');
  }

  /**
   * Long-polls the vault's notice in `slot`; a `passkey_check` or `passkey_removal` is shown here, `leave` closes,
   * anything else is handed over. `quiet`: the screen already says what is happening (a change being sent).
   */
  async function readNotice(slot: number, quiet = false): Promise<void> {
    const k = keys;
    if (!k) return;
    if (!quiet) busy();
    settle('following');
    const { id, readKey } = followSlot(k.followKey, slot);
    const read = base64UrlEncode(readKey);
    readKey.fill(0);
    let backoff = 500;
    for (;;) {
      if (keys !== k || ended) return;
      if (deps.now() >= deps.startedAt + PASSKEY_FOLLOW_LIMIT_MS) {
        ended = true;
        dropKeys();
        d.show(panel(PASSKEY_TEXT.signingIn, muted(PASSKEY_TEXT.closeWindow)));
        settle('stopped');
        return;
      }
      let value: RelayReadResponse | null;
      try {
        value = await api.readRelay(id, read, READ_WAIT_S);
      } catch (err) {
        if (err instanceof ApiError && (err.status === 403 || err.status === 410)) {
          ended = true;
          code = err.code;
          d.show(d.h('section', { class: 'panel error passkey-step', attrs: { role: 'alert' } }, d.h('h1', {}, PASSKEY_TEXT.stopped), d.h('p', {}, PASSKEY_TEXT.cantFinish), reportCode(err.code)));
          dropKeys();
          settle('stopped');
          return;
        }
        await new Promise<void>((resolve) => deps.setTimeout(resolve, backoff));
        backoff = Math.min(backoff * 2, 5_000);
        continue;
      }
      if (!value) continue;
      let n: FollowNotice;
      try {
        n = await decryptRelayValue(k.relayKey, id, value, isFollowNotice);
      } catch {
        ended = true;
        code = 'token_invalid';
        d.show(d.h('section', { class: 'panel error passkey-step', attrs: { role: 'alert' } }, d.h('h1', {}, PASSKEY_TEXT.stopped), d.h('p', {}, 'This sign-in couldn’t be read. Start again from the app.'), reportCode('token_invalid')));
        dropKeys();
        settle('stopped');
        return;
      }
      if (n.t === 'passkey_check') return showCheck(n, slot);
      if (n.t === 'passkey_removal') {
        // Only the outcome of the change this window sent: another action's (or one never sent) ends the sign-in.
        if (!change || n.action !== change.action) {
          change = null;
          return void endWith('passkey_unavailable', slot).then(() => stop('passkey_removal_mismatch'));
        }
        return showRemovalResult(n, slot, change);
      }
      // Piece 6-4: a `leave` with the later backup's offer is handed over (the follow-up mode shows it), unless this
      // browser isn't due to show it (D1028 question 6): then it closes as with nothing to show.
      if (n.t === 'leave' && n.banners.length === 0 && !(n.backup && backupOfferDue(readBackupSeen(deps.saved), deps.now()))) return leave();
      return handOver(slot, value);
    }
  }

  /** D990: the vault let the window go at the chain step, with nothing to show: it says so and closes itself. */
  function leave(): void {
    ended = true;
    dropKeys();
    d.show(d.h('section', { class: 'panel', attrs: { id: 'signin-left' } }, d.h('h1', {}, LEAVE_TEXT.heading), d.h('p', { class: 'muted' }, LEAVE_TEXT.text)));
    settle('left');
    void deps.signals.postThenLeave('left', () => deps.win.close());
  }

  /** Any other notice: the email step's follow-up mode shows it (banners, the vault's last word), from this slot. */
  function handOver(slot: number, value: RelayReadResponse): void {
    const k = keys as { relayKey: Uint8Array; followKey: Uint8Array };
    ended = true;
    const ok = deps.handOff({ relayKey: k.relayKey, followKey: k.followKey, next: slot, ahead: value });
    dropKeys();
    settle(ok ? 'handed' : 'stopped');
  }

  /**
   * D1035: "Use another way" after the notice in `slot`: `{choice: 'other'}` after it, then the chooser on the switch
   * leg. Nothing of this attempt goes on: the step's keys are dropped, and the leg is a fresh Google or email sign-in.
   */
  async function switchWay(slot: number): Promise<void> {
    if (!answering || answering.slot !== slot || !keys) return;
    answering = null;
    busy();
    settle('relaying');
    if (!(await answer(slot, { choice: 'other' }))) return;
    const k = keys;
    ended = true;
    let ok = false;
    try {
      ok = deps.other?.({ relayKey: k.relayKey, followKey: k.followKey, atSlot: slot }) ?? false;
    } finally {
      dropKeys();
    }
    settle(ok ? 'switched' : 'stopped');
  }

  // ---- the vault's `passkey_check` ----

  function showCheck(n: Extract<FollowNotice, { t: 'passkey_check' }>, slot: number): void {
    answering = { slot, n };
    switch (n.result) {
      case 'backup_refused':
        // Piece 6-4: the vault refused the backup (the sign-up itself passed): the offer again, with why. Another
        // email, or Not now: the next registering answer goes to this notice's slot, with a backup or without.
        backup = null;
        code = n.code ?? 'backup_refused';
        if (!signup) {
          void endWith('passkey_unavailable');
          return stop(code);
        }
        return showSignupOffer(code);
      case 'not_ready': {
        // W20; with this browser's saved key, Continue finishes the sign-up (a registering prompt); without it, W21.
        const saved = lastId ? savedPasskey(deps.saved, lastId) : null;
        if (saved) {
          const made: MadePasskey = { id: base64UrlDecode(saved.id), alg: saved.alg, key: base64UrlDecode(saved.key) };
          d.show(panel(PASSKEY_TEXT.notReady, actions(button('passkey-continue', PASSKEY_TEXT.continue, 'primary', () => promptRegistering(made, () => showCheck(n, slot))))));
        } else {
          // W21's screen: Try again, Use another way (6.3 H; D1035).
          d.show(
            panel(
              PASSKEY_TEXT.notReady,
              d.h('p', { attrs: { id: 'passkey-not-ready' } }, PASSKEY_TEXT.notReadyElsewhere),
              actions(button('passkey-again', PASSKEY_TEXT.tryAgain, 'primary', promptSignIn), deps.other ? button('passkey-other', PASSKEY_TEXT.anotherWay, 'ghost', () => void switchWay(slot)) : null),
            ),
          );
        }
        break;
      }
      case 'unchecked':
        // W22, the code as the window's report only.
        code = n.code ?? 'passkey_unchecked';
        d.show(
          panel(
            PASSKEY_TEXT.signingIn,
            alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'passkey-unchecked' } }, PASSKEY_TEXT.unchecked),
            reportCode(n.code ?? null),
            actions(button('passkey-again', PASSKEY_TEXT.tryAgain, 'primary', promptSignIn)),
          ),
        );
        break;
      case 'removed': {
        // D1017 lines 7 and 8 and the "move your money" line. Nothing to do here: the sign-in ends now.
        const heading = n.recorded && n.effectiveAtMs !== undefined ? `${PASSKEY_TEXT.removedOnStart}${removalDate(n.effectiveAtMs, n.waitMs)}` : PASSKEY_TEXT.removedNow;
        d.show(panel(heading, alert(d, 'warning', { class: 'note', attrs: { id: 'passkey-removed' } }, PASSKEY_TEXT.removedMoney)));
        settle('check');
        void endWith('passkey_removed');
        return;
      }
      case 'removal_waiting': {
        // D1017 line 6 (D1027), or F when the passkey itself asked. With the vault's offer (piece 6-5): "Keep this
        // passkey", "Remove that sign-in" (only for a sign-in the passkey can remove), and Continue (W11), which goes on
        // signing in with the removal left as it is (the holder may still sign in, to move the money).
        const date = removalDate(n.effectiveAtMs as number, n.waitMs);
        const line = n.self ? `${PASSKEY_TEXT.askedSelfStart}${date}.` : `${PASSKEY_TEXT.waitingStart}${date}${PASSKEY_TEXT.waitingEnd}`;
        const offered = n.change;
        const go = button('passkey-continue', PASSKEY_TEXT.continue, offered ? 'ghost' : 'primary', () => {
          answering = null;
          busy();
          void answer(slot, { choice: 'keep' }).then((ok) => (ok ? readNotice(slot + 2) : undefined));
        });
        d.show(
          panel(
            PASSKEY_TEXT.signingIn,
            alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'passkey-removal-waiting' } }, line),
            actions(
              ...(offered ? [button('passkey-keep', PASSKEY_TEXT.keep, 'primary', () => promptChange('keep', offered, n, slot))] : []),
              ...(offered?.by ? [button('passkey-remove-asker', PASSKEY_TEXT.removeAsker, 'secondary', () => confirmRemove(offered, n, slot))] : []),
              go,
            ),
          ),
        );
        break;
      }
    }
    settle('check');
  }

  // ---- piece 6-5: a change to a waiting removal ----

  /**
   * "Keep this passkey" or "Remove that sign-in": one more prompt, in the click, for this sign-in's passkey only, over
   * the challenge this window recomputes for `action`. A closed sheet comes back to the waiting screen.
   */
  function promptChange(action: PasskeyRemovalAction, offered: PasskeyRemovalChange, n: Extract<FollowNotice, { t: 'passkey_check' }>, slot: number): void {
    const timeout = sheetTimeout();
    if (timeout === null) return;
    let challenge: Uint8Array;
    try {
      challenge = removalChallenge(deps.session, offered, action);
    } catch {
      return stop('passkey_challenge');
    }
    const allow = lastId ? base64UrlDecode(lastId) : undefined;
    ask(
      'get',
      () => credentials.get(getOptions({ rpId: deps.rpId, challenge, timeout, ...(allow ? { allow } : {}) })),
      (c) => {
        const a = relayAnswer(c, null);
        if (!a) {
          code = 'webauthn_answer';
          return showCheck(n, slot);
        }
        void sendChange(action, offered, n, slot, a);
      },
      (why, errCode) => {
        code = errCode;
        if (why === 'security') return stopSecurity(errCode);
        showCheck(n, slot);
      },
    );
  }

  /**
   * D881: a removal asks first, in D881's own words ("Remove the Google account from this wallet?", what it costs,
   * "Remove it" / "Go back"). "Remove it" is the click that prompts; "Go back" shows the waiting screen again.
   */
  function confirmRemove(offered: PasskeyRemovalChange, n: Extract<FollowNotice, { t: 'passkey_check' }>, slot: number): void {
    const kind = kindName(offered.by?.provider ?? 'email');
    d.show(
      d.h(
        'section',
        { class: 'panel passkey-step', attrs: { id: 'passkey-remove-confirm-screen', 'data-provider': offered.by?.provider ?? '' } },
        d.h('h1', {}, CHANGE_TEXT.confirmTitle(kind)),
        ...deps.header(),
        alert(d, 'danger', { class: 'note', attrs: { role: 'alert', id: 'passkey-remove-what' } }, CHANGE_TEXT.confirmWhat(kind)),
        d.h('p', { attrs: { id: 'passkey-remove-next' } }, CHANGE_TEXT.later(kind)),
        d.h(
          'div',
          { class: 'actions stack' },
          button('passkey-remove-confirm', CHANGE_TEXT.removeButton, 'danger', () => promptChange('unlink', offered, n, slot)),
          button('passkey-remove-back', CHANGE_TEXT.backButton, 'secondary', () => showCheck(n, slot)),
        ),
      ),
    );
    settle('check');
  }

  /** C ("Stopping the removal") or D881's "Removing the …", while the vault checks and relays the change. */
  async function sendChange(action: PasskeyRemovalAction, offered: PasskeyRemovalChange, n: Extract<FollowNotice, { t: 'passkey_check' }>, slot: number, a: RelayPasskeyAnswer): Promise<void> {
    answering = null;
    change = { action, offered, effectiveAtMs: n.effectiveAtMs as number, waitMs: n.waitMs };
    const title = action === 'keep' ? PASSKEY_TEXT.stopping : CHANGE_TEXT.removingTitle(kindName(offered.by?.provider ?? 'email'));
    d.show(panel(title, muted(CHANGE_TEXT.working, 'passkey-change-working')));
    settle('relaying');
    const ok = await answer(slot, { removal: { action, passkey: a } });
    if (ok) await readNotice(slot + 2, true);
  }

  /** What became of the change (the removal flow's set, D1027; D881's words for a sign-in's removal). */
  function showRemovalResult(r: Extract<FollowNotice, { t: 'passkey_removal' }>, slot: number, sent: NonNullable<typeof change>): void {
    change = null;
    code = r.code ?? null;
    const app = (): Child => appWords(d, deps.appName, APP_IN_LINE);
    const say = (tone: 'success' | 'warning', ...text: Child[]) => alert(d, tone, { class: 'note', attrs: { role: tone === 'success' ? 'status' : 'alert', id: 'passkey-change-what' } }, ...text);
    const line = (id: string, ...text: Child[]) => d.h('p', { attrs: { id } }, ...text);
    const advice = (...text: Child[]) => line('passkey-change-advice', ...text);
    const kind = kindName(sent.offered.by?.provider ?? 'email');
    // The removal's date as the vault read it after the change, or as the notice that offered it said.
    const at = r.effectiveAtMs ?? sent.effectiveAtMs;
    const wait = r.waitMs ?? sent.waitMs;
    const failure = r.outcome === 'refused' ? passkeyRemovalFailure(r.code ?? '') : null;
    let title: string;
    let body: (HTMLElement | null)[];
    if (sent.action === 'keep') {
      switch (r.outcome) {
        case 'done':
          title = PASSKEY_TEXT.stoppedTitle;
          body = [say('success', PASSKEY_TEXT.stillWorks), line('passkey-change-devices', CHANGE_TEXT.signInAgain)];
          break;
        case 'none':
          title = PASSKEY_TEXT.notStoppedTitle;
          body = [say('success', PASSKEY_TEXT.nothingToStop)];
          break;
        case 'late':
          title = PASSKEY_TEXT.notStoppedTitle;
          body = [say('warning', `${PASSKEY_TEXT.tooLateStart}${removalDate(at, wait)}`)];
          break;
        case 'unknown':
          title = PASSKEY_TEXT.unknownTitle;
          body = [say('warning', PASSKEY_TEXT.unknownStopped)];
          break;
        default: {
          // G, with the date line a failed stop always adds, then H, M or N.
          title = PASSKEY_TEXT.notStoppedTitle;
          const still = line('passkey-change-date', `${PASSKEY_TEXT.stillStopsStart}${removalDate(at, wait)}.`);
          body = [say('warning', ...refusalLines(failure))];
          body.unshift(still);
          body.push(refusalAdvice(failure, advice, app));
        }
      }
    } else {
      switch (r.outcome) {
        case 'done':
          title = PASSKEY_TEXT.signInRemoved;
          body = [say('warning', PASSKEY_TEXT.backupMoney)];
          break;
        case 'late':
          title = CHANGE_TEXT.notRemovedTitle(kind);
          body = [say('warning', `${PASSKEY_TEXT.tooLateStart}${removalDate(at, wait)}`)];
          break;
        case 'refused':
          title = CHANGE_TEXT.notRemovedTitle(kind);
          body = [failure === 'changed' ? say('warning', CHANGE_TEXT.changed) : say('warning', CHANGE_TEXT.stillOpens(kind), ' ', ...refusalLines(failure)), refusalAdvice(failure, advice, app)];
          break;
        default:
          title = CHANGE_TEXT.unknownRemovedTitle;
          body = [say('warning', CHANGE_TEXT.unknownRemoved(kind))];
      }
    }
    if (r.code) body.push(reportCode(r.code));
    const late = r.outcome === 'late';
    const close = button('passkey-change-close', PASSKEY_TEXT.close, 'primary', () => {
      if (late) {
        ended = true;
        dropKeys();
        settle('stopped');
        deps.win.close();
        return;
      }
      // Go on signing in: the window closes itself when the vault lets it go.
      busy();
      void answer(slot, { choice: 'keep' }).then((ok) => (ok ? readNotice(slot + 2) : undefined));
    });
    d.show(d.h('section', { class: 'panel passkey-step', attrs: { id: 'passkey-change-result', 'data-action': sent.action, 'data-outcome': r.outcome } }, d.h('h1', {}, title), ...deps.header(), ...body, actions(close)));
    // A removal that took force first: nothing more can happen in this sign-in (its proof opens nothing).
    if (late) void endWith('passkey_removed', slot);
    settle('removal');
  }

  /** H, M or N's line for a refusal (the removal set's G to N, D881's words). */
  function refusalLines(failure: ReturnType<typeof passkeyRemovalFailure> | null): string[] {
    if (failure === 'not_you') return [PASSKEY_TEXT.notYou];
    if (failure === 'changed') return [CHANGE_TEXT.changed];
    return [PASSKEY_TEXT.busy];
  }

  /** D881's advice under H, M and N: sign in again, later for N. */
  function refusalAdvice(failure: ReturnType<typeof passkeyRemovalFailure> | null, advice: (...text: Child[]) => HTMLElement, app: () => Child): HTMLElement {
    if (failure === 'changed') return advice('Close this window, then sign in to ', app(), ' again to see them as they are now.');
    if (failure === 'not_you') return advice('Close this window, then sign in to ', app(), ' again to try again.');
    return advice('Close this window, then sign in to ', app(), ' again later to try again.');
  }

  // Piece 6-4: resumed on /login/email after the backup's email step.
  if (deps.resume) backupDone(deps.resume.backup);

  return {
    get stage() {
      return stage;
    },
    get code() {
      return code;
    },
    settled: () => new Promise<PasskeyStage>((resolve) => waiters.push(resolve)),
    signIn: promptSignIn,
    create: promptCreate,
    backupDone,
  };
}
