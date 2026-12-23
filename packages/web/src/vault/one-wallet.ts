// The sign-in's side of the check before a new wallet opens ("one wallet per person"): Google and email with the same
// address open the same wallet, so POST /v1/login refuses a first sign-in whose other sign-in has, or is just opening, a
// wallet here. This file reads those refusals; login.ts acts on them. Nothing was sent to NEAR when one comes, so the
// sign-in goes on with the same session and the same tokens.
//
// The rule the pages keep: only POST /v1/login decides. google-match's `check` says when the window may leave early, and
// never lets a sign-in through.
//
// Adding a sign-in to a wallet (`sendLink`, below) asks the same question of POST /v1/link: an added sign-in is one more
// door to a wallet, so its address may not already lead to another one.
import { ApiError, type FollowNotice, type LinkBody, type RelayPayload } from '@hana-id/core';

/** Every answer of the check, besides `link_pending` (an older code with its own words). */
export const NEW_WALLET_CODES = ['other_sign_in_has_wallet', 'other_sign_in_in_use', 'google_address_needed', 'google_wallet_unknown', 'match_first', 'wallet_check_unavailable', 'wallet_not_open'] as const;

/**
 * User Timing marks of a new person's sign-in while the check is on, in the wallet page's own frame beside `hana-signin:*`
 * and `hana-early:*`: `sent` (a login that would open a wallet left for the API), `refused` (the check answered it
 * instead: nothing went to NEAR, and a `sent` after it is the same sign-in's next try), `clear` (google-match said that
 * the window may leave early). For measuring with the browser's tools: fixed names only, never whose sign-in or why it
 * was refused; nothing is sent or logged, and no decision reads them.
 */
export const NEW_WALLET_MARKS = Object.freeze({ sent: 'hana-wallet:sent', refused: 'hana-wallet:refused', clear: 'hana-wallet:clear' });

/** The answers a sign-in acts on, told to `PendingLogin` by the chain step (`wallet_check_unavailable` is its own, below). */
export type RefusalCode = 'other_sign_in_has_wallet' | 'other_sign_in_in_use' | 'google_address_needed' | 'google_wallet_unknown' | 'match_first';
const REFUSALS: readonly string[] = ['other_sign_in_has_wallet', 'other_sign_in_in_use', 'google_address_needed', 'google_wallet_unknown', 'match_first'] satisfies RefusalCode[];

export interface Refusal {
  code: RefusalCode;
  /** The other sign-in, for the two codes that name one. */
  method: 'google' | 'email' | null;
  /** The wallet was made with a passkey. */
  root: 'passkey' | null;
  /** The API's answer: its request ID goes with an error this ends in. */
  from: ApiError;
}

/** What POST /v1/login refused a new wallet with, or null for anything else (`wallet_check_unavailable` included). */
export function refusalOf(e: unknown): Refusal | null {
  if (!(e instanceof ApiError) || e.status !== 409 || !REFUSALS.includes(e.code)) return null;
  const { method, root } = e.details;
  return { code: e.code as RefusalCode, method: method === 'google' || method === 'email' ? method : null, root: root === 'passkey' ? 'passkey' : null, from: e };
}

/** The check couldn't be made: asked once more after WALLET_CHECK_WAIT_MS, then the plain "try again". */
export const walletCheckUnavailable = (e: unknown): boolean => e instanceof ApiError && e.code === 'wallet_check_unavailable';
export const WALLET_CHECK_WAIT_MS = 2_000;
/**
 * An added sign-in whose other sign-in was used a moment ago (`other_sign_in_in_use`) is asked about once more after this.
 * The email service lets one through once a final NEAR block is 5 s later than that use (its `CLOCK_MARGIN_MS`), and a
 * block is final about 2 s after it was made: a person who adds a second sign-in right after the first waits it out.
 */
export const IN_USE_WAIT_MS = 8_000;

/** Thrown by the chain step to the sign-in that runs it, and never past it. */
export class NewWalletRefused extends Error {
  constructor(readonly refusal: Refusal) {
    super('new_wallet_refused');
  }
}

/**
 * Thrown when the person goes on with the other sign-in, after the notice in follow-up slot `atSlot`: the sign-in reads
 * its token on a leg of its own (core `passkeySwitchLeg`). Never leaves the vault.
 */
export class OtherSignIn extends Error {
  constructor(readonly atSlot: number) {
    super('other_sign_in');
  }
}

/** How many times one sign-in is asked again after a refusal, and how many times it may change to the other sign-in. */
export const REFUSED_ROUNDS_MAX = 6;
export const OTHER_LEGS_MAX = 3;

// ---- adding a sign-in to a wallet (POST /v1/link) ----

/**
 * Why a sign-in can't be added, in the window's terms: its address already has a wallet here (`has_wallet`); its other
 * sign-in waits to join one (`link_pending`); that other sign-in was used a moment ago (`try_later`); Google
 * hasn't confirmed the added account's address, as the window read from Google (`unverified`); or there was no certain answer (`try_again`).
 */
export type LinkStop = 'has_wallet' | 'link_pending' | 'try_later' | 'unverified' | 'try_again';

export type LinkSent =
  | { kind: 'added'; effectiveAtMs: number }
  /** Nothing was added, for a reason the window says. */
  | { kind: 'stopped'; stop: LinkStop; from: ApiError }
  /** The person left a question without an answer that goes on, or refused it: nothing was added. */
  | { kind: 'declined' }
  /** `mayGoOn` said no before a request was sent again: nothing was added. */
  | { kind: 'held' }
  /** Every other end of the request, as it was before the check: the caller judges it. */
  | { kind: 'failed'; error: unknown };

export interface LinkSend {
  body: LinkBody;
  /** The sign-in being added. */
  added: 'google' | 'email';
  /** Its `sub`, for the Google account to ask the address of. */
  sub: string;
  /** The wallet has a Google sign-in already, waiting or not: its owner is asked about another Google account only. */
  hasGoogle: boolean;
  /** Whether the check is on now, as the vault knows it. */
  on: () => boolean;
  send: (body: LinkBody) => Promise<{ effectiveAtMs: number }>;
  /** Shows one screen; its answer, or null when no screen can be shown any more. */
  ask: (n: FollowNotice) => Promise<RelayPayload | null>;
  wait: (ms: number) => Promise<void>;
  mayGoOn: () => boolean;
  /** Every answer of the check, as it comes; `tells`: it says something about the person's other sign-in. */
  heard?: (tells: boolean) => void;
}

/** Whether POST /v1/link's answer `e` is one of the check's own. */
const isLinkCheck = (e: ApiError): boolean => e.code === 'link_pending' || (NEW_WALLET_CODES as readonly string[]).includes(e.code);
const TELLS_NOTHING: ReadonlySet<string> = new Set(['wallet_not_open', 'wallet_check_unavailable', 'google_address_needed']);

/**
 * Sends POST /v1/link, and the same body again where the check asks for it: once after a short wait (no certain answer, or
 * a wallet opened a moment ago), once after a longer one (the other sign-in was used a moment ago), once after Google gave
 * the address, and once with the person's "No" to the question about Google. Each at most once and only one of the two
 * questions fits a sign-in, so at most four requests. A refusal by the check adds nothing and leaves the tokens usable.
 */
export async function sendLink(x: LinkSend): Promise<LinkSent> {
  let { body } = x;
  let waited = false;
  let inUse = false;
  let addressAsked = false;
  for (;;) {
    let e: ApiError;
    try {
      return { kind: 'added', effectiveAtMs: (await x.send(body)).effectiveAtMs };
    } catch (error) {
      if (!(error instanceof ApiError)) return { kind: 'failed', error };
      e = error;
    }
    // An answer from before the check: without it, the caller judges it as it did.
    if (e.code === 'link_pending' && !x.on()) return { kind: 'failed', error: e };
    if (isLinkCheck(e)) x.heard?.(!TELLS_NOTHING.has(e.code));
    const stopped = (stop: LinkStop): LinkSent => ({ kind: 'stopped', stop, from: e });
    switch (e.code) {
      case 'near_unavailable':
      case 'wallet_not_open':
      case 'wallet_check_unavailable':
        // Without the check a failed read of NEAR ends the request at once, as before.
        if (e.code === 'near_unavailable' && !x.on()) return { kind: 'failed', error: e };
        if (waited) return stopped('try_again');
        waited = true;
        await x.wait(WALLET_CHECK_WAIT_MS);
        break;
      case 'google_address_needed': {
        if (x.added !== 'google' || addressAsked) return stopped('try_again');
        addressAsked = true;
        // The window gives the address to the email service as Google answers; its answer here only says that it did.
        const reply = await x.ask({ t: 'email_consent', reason: 'declined', loginHint: x.sub, link: true });
        if (reply === null) return stopped('try_again');
        if ('error' in reply && reply.error === 'google_email_unverified') return stopped('unverified');
        if (!('accessToken' in reply) || 'idToken' in reply) return { kind: 'declined' };
        break;
      }
      case 'google_wallet_unknown': {
        if (x.added !== 'email' || body.noGoogleHere) return stopped('try_again');
        const reply = await x.ask({ t: 'google_before', backup: true, ...(x.hasGoogle ? { another: true as const } : {}) });
        if (reply === null) return stopped('try_again');
        if ('choice' in reply && reply.choice === 'yes') return stopped('has_wallet');
        // Only the person's own "No" says so.
        if (!('choice' in reply) || reply.choice !== 'no') return { kind: 'declined' };
        body = { ...body, noGoogleHere: true };
        break;
      }
      case 'other_sign_in_has_wallet':
        return stopped('has_wallet');
      case 'other_sign_in_in_use':
        if (inUse) return stopped('try_later');
        inUse = true;
        await x.wait(IN_USE_WAIT_MS);
        break;
      case 'link_pending':
        return stopped('link_pending');
      case 'link_refused':
        return x.on() && (e.details.reason === 'has_wallet' || e.details.reason === 'already_linked') ? stopped('has_wallet') : { kind: 'failed', error: e };
      default:
        return { kind: 'failed', error: e };
    }
    if (!x.mayGoOn()) return { kind: 'held' };
  }
}
