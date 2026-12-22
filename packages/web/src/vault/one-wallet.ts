// The sign-in's side of the check before a new wallet opens ("one wallet per person"): Google and email with the same
// address open the same wallet, so POST /v1/login refuses a first sign-in whose other sign-in has, or is just opening, a
// wallet here. This file reads those refusals; login.ts acts on them. Nothing was sent to NEAR when one comes, so the
// sign-in goes on with the same session and the same tokens.
//
// The rule the pages keep: only POST /v1/login decides. google-match's `check` says when the window may leave early, and
// never lets a sign-in through.
import { ApiError } from '@hana-id/core';

/** Every answer of the check, besides `link_pending` (an older code with its own words). */
export const NEW_WALLET_CODES = ['other_sign_in_has_wallet', 'other_sign_in_in_use', 'google_address_needed', 'google_wallet_unknown', 'match_first', 'wallet_check_unavailable', 'wallet_not_open'] as const;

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
