// Passport Home's "Keep this passkey" (docs/passkey-spec.md "Piece 6", 6-6; D1017, D1021, D1027; D1039): on the
// passkey's own row of a wallet whose removal waits, signed in to Home with that passkey. One press is one passkey
// prompt and one `POST /v1/home/link/retire/cancel` for that one wallet; its outcome is shown in the row
// (home-sign-ins.ts mounts it). Keeping changes nothing that a mistake could hurt (the passkey keeps working), so there
// is no confirmation step.
//
// The proof (the spec's "Exactly what it sends"): an ordinary passkey proof whose `aud` is `passkey:<scope>`, never
// `hana-home`, with the `cancel-retire-root` nonce of that wallet: the root and the actor are the passkey's own identity
// key, the account's epoch as the ways to sign in last read it, and 32 random bytes of salt. Only the passkey Home is
// signed in with is offered and accepted (home-passkey.ts). This flow never builds a `retire-root` nonce (only a backup's "Remove this passkey" does, home-passkey-remove.ts, D1042).
//
// Outcomes (D1027), never on the API's word alone: after every answer the passkey's identity is read again on both
// NEAR providers (as the vault's own Keep does, 6-5), and a result is shown only where the chain agrees with it.
// Sent and done, "Removal stopped" (E); `no_removal`, "Nothing to stop. The passkey still works." (J);
// `sign_in_removed`, "Too late. Passkey removed on …" (L); refused before anything ran, "Removal not stopped" with the
// reason and "The passkey still stops working on …" (G, with Home's own forms of H, M and N); anything the page can't be
// sure of, "We couldn't check the removal" (O) with "Show again". A cancelled device sheet sends nothing and shows
// nothing: the row is as it was.
//
// SECURITY: the proof is held only until the request is sent, then dropped; the salt is zeroed. Nothing here is written
// to storage, a URL, a log or a message. Every text is a text node.
import { ApiError, CANCEL_RETIRE_ROOT_ACTION, type IdentityView, base64UrlDecode, fromHex, linkChangeNonce, randomBytes, toHex } from '@hana-id/core';
import { PASSKEY_PROOF_TTL_MS, passkeyAud } from '@hana-id/core/passkey';
import type { ServerClock } from './clock.ts';
import { type Child, type Dom, supportCode } from './dom.ts';
import type { HomeApi, HomeIdentity } from './home-api.ts';
import { CANCEL_TEXT, HOME_GATE_401_CODES, cancelOutcome } from './home-link-cancel.ts';
import { HOME_PASSKEY_TEXT, type HomePasskeyDeps, type HomePasskeyOutcome, type KnownPasskey, homePasskeyProof } from './home-passkey.ts';
import { plainProblem } from './home-problems.ts';
import type { GestureCheck, PageWindow } from './page-window.ts';
import { BTN, alert } from './ui.ts';
import { readPasskeyIdentityOrDoubt } from '../vault/passkey.ts';

const SALT_BYTES = 32;

/** Why a stop didn't happen, by group: the reason line it shows under "Removal not stopped". */
export type KeepGroup = 'you' | 'changed' | 'now' | 'signed_out' | 'check' | 'browser';

export type KeepOutcome =
  | { kind: 'done'; sharesRevoked: boolean }
  /** `no_removal`: none waits (already stopped, perhaps elsewhere). */
  | { kind: 'nothing_to_stop'; code: string }
  /** `sign_in_removed`: the removal took force before the stop (when, from the chain's own read, if there was one). */
  | { kind: 'too_late'; code: string; atMs?: number; waitMs?: number }
  | { kind: 'not_stopped'; group: KeepGroup; code: string }
  | { kind: 'unknown'; code: string };

/** What an answer of `POST /v1/home/link/retire/cancel` that wasn't a success means (fail closed: unknown unless certain). */
export function keepOutcome(err: unknown): KeepOutcome {
  if (!(err instanceof ApiError)) return { kind: 'unknown', code: 'api_unavailable' };
  const code = /^[a-z][a-z0-9_]{0,63}$/u.test(err.code) ? err.code : 'error';
  const reason = typeof err.details.reason === 'string' ? err.details.reason : null;
  // Prechecked (`link_refused`) or the contract's own reverted answer, with the rule that refused it.
  if ((code === 'link_refused' || code === 'contract_rejected') && reason === 'no_removal') return { kind: 'nothing_to_stop', code: 'no_removal' };
  if (code === 'sign_in_removed' || (code === 'contract_rejected' && reason === 'sign_in_removed')) return { kind: 'too_late', code: 'sign_in_removed' };
  if (err.status === 401) return { kind: 'not_stopped', group: HOME_GATE_401_CODES.has(code) ? 'signed_out' : 'now', code };
  // The route refuses a proof it can't verify with 403 (Home's gate keeps 401 for Home's own sign-in), before any relay.
  if (err.status === 403) return { kind: 'not_stopped', group: 'you', code };
  const o = cancelOutcome(err);
  return o.kind === 'unknown' ? o : { kind: 'not_stopped', group: o.group === 'check' ? 'now' : o.group, code: o.code };
}

/**
 * The outcome the page may show, from the API's answer and the passkey's identity read again on both providers right
 * after it (`view` null: the read failed or the providers disagree). Fail closed: a result is shown only where the chain
 * agrees with it; anything else, another removal than the row's included, is O.
 */
export function keepChecked(o: KeepOutcome, view: IdentityView | null, row: Pick<KeepRow, 'stops'>): KeepOutcome {
  const unknown = (): KeepOutcome => ({ kind: 'unknown', code: o.kind === 'done' ? 'unchecked' : o.code });
  if (!view) return unknown();
  const r = view.retirement;
  const late = (): KeepOutcome => ({ kind: 'too_late', code: 'sign_in_removed', atMs: r?.inForceAtMs ?? r?.effectiveAtMs ?? row.stops.atMs, waitMs: r ? Math.max(0, r.effectiveAtMs - r.requestedAtMs) : row.stops.waitMs });
  switch (o.kind) {
    case 'done':
    case 'nothing_to_stop':
      return r ? unknown() : o;
    case 'too_late':
      return r?.inForce ? late() : unknown();
    case 'unknown':
      // A lost answer may still have landed: none waiting is the passkey kept, in force is too late; still waiting, O.
      if (!r) return { kind: 'done', sharesRevoked: false };
      return r.inForce ? late() : unknown();
    case 'not_stopped':
      // Refused before anything ran: the removal should be the row's, still waiting. The chain says otherwise: it ended
      // (nothing to stop), took force (too late), or is another one (can't tell).
      if (!r) return { kind: 'nothing_to_stop', code: o.code };
      if (r.inForce) return late();
      return r.requestedAtMs === row.stops.requestedAtMs ? o : unknown();
  }
}

/** The reason line of "Removal not stopped", by group. */
export function keepReason(group: KeepGroup, code: string): string {
  switch (group) {
    case 'you':
      return CANCEL_TEXT.notYou;
    case 'changed':
      return `${CANCEL_TEXT.changed} ${CANCEL_TEXT.changedNext}`;
    case 'signed_out':
      return plainProblem('home_signed_out').text;
    case 'now':
      return CANCEL_TEXT.notNow;
    case 'browser':
      return HOME_PASSKEY_TEXT.noWebAuthn;
    case 'check':
      return code === 'webauthn_security' ? HOME_PASSKEY_TEXT.stopped : HOME_PASSKEY_TEXT.unchecked;
  }
}

/** What the flow needs of the row: the wallet, its removal's date (for G and L) and the account's epoch as read. */
export interface KeepRow {
  scopeId: string;
  /** The passkey's own identity key (hex): the root and the actor of the nonce. */
  key: string;
  epoch: number;
  /** When the waiting removal takes force, how long it waited (for the date's form) and when it was asked. */
  stops: { atMs: number; waitMs: number; requestedAtMs: number };
}

export interface HomePasskeyKeepDeps {
  win: PageWindow;
  d: Dom;
  signer: string;
  api: Pick<HomeApi, 'retireCancel'>;
  clock: ServerClock;
  isGesture: GestureCheck;
  /** The prompt's own needs (home-passkey.ts). */
  passkey: Omit<HomePasskeyDeps, 'win' | 'now'>;
  /** Home's live passkey sign-in, or null: its identity signs the request, its passkey is the only one asked for. */
  session: () => { identity: HomeIdentity; passkey: KnownPasskey } | null;
  /** The date words of a removal (home-sign-ins.ts `removalDate`). */
  date: (atMs: number, waitMs: number) => string;
  /** The API refused Home's sign-in itself (a 401). */
  onSignedOut: () => void;
  /** After a stop, or "Show again": the section reads the ways to sign in again. */
  showAgain: () => void;
  /** Something on screen changed: the section draws again. */
  changed: () => void;
  track: (p: Promise<unknown>) => void;
}

export type HomePasskeyKeepStage = 'prompting' | 'working' | 'done';

export interface HomePasskeyKeep {
  /** The step on screen, or `outcome` once there is one; null when nothing is open. */
  readonly stage: HomePasskeyKeepStage | 'result' | null;
  readonly scopeId: string | null;
  readonly outcome: KeepOutcome | null;
  /** "Keep this passkey" on the row (`i`: its place in the list): the prompt, in the click. */
  keep(row: KeepRow, i: number): void;
  /** The row's own part: the button, or the flow's step or result on it. */
  panel(row: KeepRow, i: number, disabled: boolean): HTMLElement;
  /** The user left the app's page: a prompt ends (nothing sent); a request in flight runs on. */
  leave(): void;
  /** Signed out or another account: everything ends. */
  drop(): void;
}

export function startHomePasskeyKeep(deps: HomePasskeyKeepDeps): HomePasskeyKeep {
  const { d, isGesture, clock } = deps;
  let stage: HomePasskeyKeepStage | 'result' | null = null;
  let current: KeepRow | null = null;
  let outcome: KeepOutcome | null = null;
  /** The row's place in the list, for its button's id (focus goes back to it). */
  let at = 0;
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
      deps.win.document.getElementById(id)?.focus();
    } catch {
      // Focus is a convenience.
    }
  };
  const show = (): void => {
    deps.changed();
    focus('home-passkey-keep-title');
  };

  function end(): void {
    run += 1;
    stage = null;
    current = null;
    outcome = null;
  }

  function finish(mine: number, o: KeepOutcome): void {
    if (run !== mine) return;
    outcome = o;
    stage = o.kind === 'done' ? 'done' : 'result';
    show();
  }

  /** A prompt that gave no proof: nothing was sent. A closed sheet leaves the row as it was. */
  function promptFailed(mine: number, p: Exclude<HomePasskeyOutcome, { kind: 'ok' }>): void {
    if (run !== mine) return;
    if (p.kind === 'cancelled') {
      end();
      deps.changed();
      focus(`home-passkey-keep-${at}`);
      return;
    }
    const group: KeepGroup = p.kind === 'no_webauthn' ? 'browser' : p.kind === 'mismatch' ? 'you' : 'check';
    const code = p.kind === 'unchecked' || p.kind === 'security' ? p.code : p.kind;
    finish(mine, { kind: 'not_stopped', group, code });
  }

  async function send(mine: number, row: KeepRow, identity: HomeIdentity, proofOf: Promise<HomePasskeyOutcome>, salt: Uint8Array): Promise<void> {
    try {
      const p = await proofOf;
      if (run !== mine) return;
      if (p.kind !== 'ok') return promptFailed(mine, p);
      stage = 'working';
      show();
      const body = { jwt: p.proof, epoch: row.epoch, salt: [...salt], scopeId: row.scopeId };
      let o: KeepOutcome;
      try {
        const out = await deps.api.retireCancel(identity, body);
        o = { kind: 'done', sharesRevoked: out.sharesRevoked };
      } catch (err) {
        o = keepOutcome(err);
        if (o.kind === 'not_stopped' && o.group === 'signed_out') deps.onSignedOut();
      } finally {
        body.jwt = '';
        body.salt.fill(0);
      }
      if (run !== mine) return;
      const read = await readPasskeyIdentityOrDoubt(deps.passkey.near.independent(deps.signer), row.scopeId, toHex(p.passkey.keyId));
      finish(mine, keepChecked(o, 'code' in read ? null : read, row));
    } finally {
      salt.fill(0);
    }
  }

  function keep(row: KeepRow, i: number): void {
    if (stage === 'prompting' || stage === 'working') return;
    end();
    const mine = run;
    current = row;
    at = i;
    const live = deps.session();
    if (!live) return finish(mine, { kind: 'not_stopped', group: 'signed_out', code: 'home_signed_out' });
    const salt = randomBytes(SALT_BYTES);
    const ik = fromHex(row.key);
    // The root and the actor are the passkey itself (a passkey is only ever a root).
    const nonce = base64UrlDecode(linkChangeNonce(deps.signer, row.scopeId, CANCEL_RETIRE_ROOT_ACTION, ik, ik, row.epoch, salt));
    const claims = { aud: passkeyAud(row.scopeId), nonce, expiresAtMs: clock.now() + PASSKEY_PROOF_TTL_MS };
    // The device's sheet is asked for now, inside the click.
    const proofOf = homePasskeyProof({ ...deps.passkey, win: deps.win, now: () => clock.now() }, claims, live.passkey);
    stage = 'prompting';
    show();
    deps.track(send(mine, row, live.identity, proofOf, salt));
  }

  function panel(row: KeepRow, i: number, disabled: boolean): HTMLElement {
    const title = (text: string): HTMLElement => d.h('h3', { class: 'home-sign-in-cancel-title', attrs: { id: 'home-passkey-keep-title', tabindex: '-1' } }, text);
    const box = (tone: 'info' | 'success' | 'warning', ...children: Child[]): HTMLElement =>
      alert(d, tone, { tag: 'div', class: 'home-sign-in-cancel', attrs: { id: 'home-passkey-keep', 'data-stage': stage ?? 'none', ...(outcome ? { 'data-outcome': outcome.kind } : {}) } }, ...children);
    const code = (c: string): HTMLElement => d.h('p', { class: 'code muted' }, supportCode(c));
    const stillStops = (): HTMLElement => d.h('p', { attrs: { id: 'home-passkey-keep-date' } }, `${HOME_PASSKEY_TEXT.stillStopsStart}${deps.date(row.stops.atMs, row.stops.waitMs)}${HOME_PASSKEY_TEXT.stillStopsEnd}`);
    const close = (): HTMLButtonElement =>
      button(CANCEL_TEXT.close, 'home-passkey-keep-close', () => {
        const reread = outcome?.kind === 'done' || outcome?.kind === 'nothing_to_stop' || outcome?.kind === 'too_late';
        end();
        if (reread) deps.showAgain();
        else {
          deps.changed();
          focus(`home-passkey-keep-${i}`);
        }
      });
    if (current?.scopeId !== row.scopeId || stage === null) {
      return d.h('div', { class: 'home-sign-in-keep' }, button(HOME_PASSKEY_TEXT.keep, `home-passkey-keep-${i}`, () => keep(row, i), { kind: 'primary', disabled }));
    }
    switch (stage) {
      case 'prompting':
        return box('info', title(HOME_PASSKEY_TEXT.stopping), d.h('p', { class: 'muted', attrs: { role: 'status' } }, HOME_PASSKEY_TEXT.useYours));
      case 'working':
        return box('info', title(HOME_PASSKEY_TEXT.stopping), d.h('p', { class: 'muted', attrs: { role: 'status' } }, CANCEL_TEXT.working));
      case 'done': {
        const o = outcome as Extract<KeepOutcome, { kind: 'done' }>;
        return box(
          'success',
          title(HOME_PASSKEY_TEXT.stoppedTitle),
          d.h('p', { attrs: { id: 'home-passkey-keep-what' } }, HOME_PASSKEY_TEXT.stillWorks),
          d.h('p', { attrs: { id: 'home-passkey-keep-devices' } }, o.sharesRevoked ? CANCEL_TEXT.devices : CANCEL_TEXT.devicesStay),
          d.h('div', { class: 'actions start' }, close()),
        );
      }
      case 'result': {
        const o = outcome as KeepOutcome;
        switch (o.kind) {
          case 'nothing_to_stop':
            return box('success', title(HOME_PASSKEY_TEXT.nothingToStop), d.h('div', { class: 'actions start' }, close()));
          case 'too_late':
            return box('warning', title(`${HOME_PASSKEY_TEXT.tooLateStart}${deps.date(o.atMs ?? row.stops.atMs, o.waitMs ?? row.stops.waitMs)}`), code(o.code), d.h('div', { class: 'actions start' }, close()));
          case 'not_stopped':
            return box('warning', title(HOME_PASSKEY_TEXT.notStoppedTitle), d.h('p', { attrs: { id: 'home-passkey-keep-why' } }, keepReason(o.group, o.code)), stillStops(), code(o.code), d.h('div', { class: 'actions start' }, close()));
          case 'unknown':
          default:
            return box(
              'warning',
              title(HOME_PASSKEY_TEXT.unknownTitle),
              d.h('p', {}, HOME_PASSKEY_TEXT.unknown),
              code(o.kind === 'unknown' ? o.code : 'error'),
              d.h(
                'div',
                { class: 'actions start' },
                button(CANCEL_TEXT.showAgain, 'home-passkey-keep-again', () => {
                  end();
                  deps.showAgain();
                }),
                close(),
              ),
            );
        }
      }
    }
    return d.h('div');
  }

  return {
    get stage() {
      return stage;
    },
    get scopeId() {
      return current?.scopeId ?? null;
    },
    get outcome() {
      return outcome;
    },
    keep,
    panel,
    leave() {
      if (stage === 'working') return;
      end();
    },
    drop() {
      end();
    },
  };
}
