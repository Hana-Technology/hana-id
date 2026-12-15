// `purpose` and `commitment` of `start` (spec "Endpoints"): the commitment carries every input of that purpose's
// nonce, never the nonce itself, and the issuer computes the nonce with the pinned signer. Byte arrays are JSON arrays
// of numbers (as the API's bodies and the contract's arguments); identity keys are 64 lowercase hex characters (as the
// contract's views and arguments).
import { HOME_IDENTITY_MAX_LIFETIME_MS, HOME_KEY_BYTES, HOME_SALT_BYTES, homeNonce } from '@hana-id/core/home';
import { isDevEnv } from '@hana-id/env/origins';
import { KEY_INDEX_LIMIT, MAX_USES_LIMIT, fromHex, sha256 } from './bytes.ts';
import { isObj, onlyKeys } from './http.ts';
import { EMAIL_PROVIDER, LINK_CHANGE_ACTIONS, RETIRE_ROOT_ACTION, type LinkChangeAction, type SessionCommitment, isRemovalAction, linkAccountPreimage, linkChangePreimage, linkNewPreimage, nonceOf, sessionNonceOf, sessionPreimage, signupBackupPreimage } from './layouts.ts';

/**
 * Every purpose an email token can serve. `auto_link` challenges are created by google-match only (D195); `home` and
 * `home_session` by Hana Home's route only (`POST /v1/email/home/start`). `signup_backup` (D1034): this email as the
 * backup chosen at a passkey's sign-up (the contract's `signup_link`, D1030).
 */
export const PURPOSES = ['session', 'link_new', 'link_account', 'link_change', 'auto_link', 'home', 'home_session', 'signup_backup'] as const;
export type Purpose = (typeof PURPOSES)[number];
/** The purposes `start` accepts. Never a Home purpose: those need no app, and `start` is gated on one. */
export const START_PURPOSES: readonly Purpose[] = ['session', 'link_new', 'link_account', 'link_change', 'signup_backup'];
/**
 * Hana Home's purposes: `home` is the Home identity (its nonce commits to the Home key and can never open a session),
 * `home_session` the one-use session Hana Home opens one app's wallet with.
 */
export type HomePurpose = 'home' | 'home_session';
export const isHomePurpose = (p: Purpose): p is HomePurpose => p === 'home' || p === 'home_session';
/** A Home session ends within this (the API's `POST /v1/home/login` rule: one use, key index 0, at most 20 minutes). */
export const HOME_SESSION_MAX_MS = 20 * 60_000;
/** What Hana Home asks a code for: its own sign-in, or opening one app's wallet. */
export const HOME_KINDS = ['identity', 'derive'] as const;
/**
 * A third kind, only against a contract that has removals (layout v7): the code of Passport Home's "Remove this
 * passkey" for an email backup (D1046). Not in `HOME_KINDS`: on an older contract it is an unknown kind, answered as
 * one has always been.
 */
export const HOME_RETIRE_KIND = 'retire';

export interface HomeRetireCommitment {
  scopeId: string;
  /** The identity key (hex) of the passkey the wallet was made with: the account's root. */
  rootIk: string;
  /** The account's epoch the page read. */
  epoch: number;
  salt: Uint8Array;
}

/**
 * The commitment of a Home removal code: exactly `{scopeId, rootIk, epoch, salt}`. It has no action (always
 * `retire-root`: this route can never mint a cancel's, an unlink's or any other nonce) and no actor (always the email
 * identity of the address the code goes to, which the issuer computes itself, `homeRetireNonce`).
 */
export function parseHomeRetireCommitment(commitment: unknown): Checked<HomeRetireCommitment> {
  if (!isObj(commitment) || !onlyKeys(commitment, ['scopeId', 'rootIk', 'epoch', 'salt'])) return bad('commitment must be {scopeId, rootIk, epoch, salt}');
  const { scopeId, rootIk, epoch, salt } = commitment;
  if (!isScopeId(scopeId) || !isIk(rootIk) || !isU64(epoch) || !isBytes(salt, 16, 64)) return bad('Malformed retire commitment');
  return { ok: true, value: { scopeId, rootIk, epoch, salt: Uint8Array.from(salt) } };
}

/** The `retire-root` nonce of a Home removal code: the contract's `link_change` nonce with the actor `actorIk` (hex). */
export const homeRetireNonce = (signer: string, c: HomeRetireCommitment, actorIk: string): string =>
  nonceOf(linkChangePreimage(signer, c.scopeId, RETIRE_ROOT_ACTION, fromHex(c.rootIk), fromHex(actorIk), c.epoch, c.salt));

/**
 * The longest session a `session` commitment may ask for: the API's own figure for the env (apps/api/src/validate.ts
 * `maxSessionMs`). 24 hours by default; 7 days where the env turned longer sessions on (manifest
 * `longSessions.enabled` → this Worker's var `LONG_SESSIONS = "on"` too, D1008). The API and the contract judge the
 * session's end themselves; this bound only keeps a code from being mailed for a session neither would open.
 */
export const MAX_SESSION_MS = 24 * 60 * 60_000;
export const LONG_MAX_SESSION_MS = 7 * 24 * 60 * 60_000;
/** Only in a dev env on testnet (`ENV_NAME` `local*`/`sandbox*`, `NEAR_NETWORK` `testnet`, D1074), as the API's `longSessionsOn`. */
export const longSessionsOn = (env: { LONG_SESSIONS?: string; ENV_NAME?: string; NEAR_NETWORK?: string }): boolean =>
  env.LONG_SESSIONS === 'on' && env.NEAR_NETWORK === 'testnet' && isDevEnv(env.ENV_NAME ?? '');
export const maxSessionMs = (env: { LONG_SESSIONS?: string; ENV_NAME?: string; NEAR_NETWORK?: string }): number => (longSessionsOn(env) ? LONG_MAX_SESSION_MS : MAX_SESSION_MS);
const SKEW_MS = 5 * 60_000;

const isBytes = (v: unknown, min: number, max: number): v is number[] =>
  Array.isArray(v) && v.length >= min && v.length <= max && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);
const isU64 = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isIk = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);
export const isScopeId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9]{1,64}$/u.test(v);

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };
const bad = (message: string): { ok: false; message: string } => ({ ok: false, message });

/** The session nonce fields (`session` purpose, and google-match's commitment). */
export function parseSessionCommitment(v: unknown, now: number, maxMs: number = MAX_SESSION_MS): Checked<SessionCommitment> {
  if (!isObj(v) || !onlyKeys(v, ['scopeId', 'sessionPublicKey', 'expiresAtMs', 'keyIndex', 'maxUses', 'salt'])) return bad('commitment must be {scopeId, sessionPublicKey, expiresAtMs, keyIndex, maxUses, salt}');
  const { scopeId, sessionPublicKey, expiresAtMs, keyIndex, maxUses, salt } = v;
  if (!isScopeId(scopeId)) return bad('commitment.scopeId is malformed');
  if (!isBytes(sessionPublicKey, 32, 32)) return bad('commitment.sessionPublicKey must be 32 bytes');
  if (!isBytes(salt, 16, 64)) return bad('commitment.salt must be 16 to 64 bytes');
  if (!isU64(expiresAtMs) || expiresAtMs <= now || expiresAtMs > now + maxMs + SKEW_MS) return bad(maxMs === LONG_MAX_SESSION_MS ? 'commitment.expiresAtMs must be in the next 7 days' : 'commitment.expiresAtMs must be in the next 24 hours');
  if (!Number.isInteger(keyIndex) || (keyIndex as number) < 0 || (keyIndex as number) > KEY_INDEX_LIMIT) return bad('commitment.keyIndex must be 0 to 2^31 - 1');
  if (!Number.isInteger(maxUses) || (maxUses as number) < 1 || (maxUses as number) > MAX_USES_LIMIT) return bad(`commitment.maxUses must be 1 to ${MAX_USES_LIMIT}`);
  return { ok: true, value: { scopeId, sessionPublicKey: Uint8Array.from(sessionPublicKey), expiresAtMs, keyIndex: keyIndex as number, maxUses: maxUses as number, salt: Uint8Array.from(salt) } };
}

export interface ParsedHomeCommitment {
  purpose: HomePurpose;
  /** The scope a `home_session` token opens; null for the Home identity, which is for no scope. */
  scopeId: string | null;
  /** The token's nonce, computed here from the typed inputs: never a value the caller sent. */
  nonce: string;
}

/**
 * Hana Home's commitment and its nonce. The nonce is always computed here, from typed fields of fixed sizes, with the
 * pinned signer; the body has no field a nonce could be passed in. So a `hana-home` token's nonce is either a Home
 * nonce (domain `hana-id/home/v1`) or a session nonce (`hana-id/session/v1`), never a client proof's or a link's: an
 * owner can't get a token to register this audience on their scope with (the contract's audience-shape rule refuses
 * it too).
 * - `identity`: `{homePublicKey (32 bytes), expiresAtMs, salt (32 bytes)}`, ending after now and at most 20 minutes away
 *   (the API's Home identity rule): `homeNonce`.
 * - `derive`: the session commitment, with key index 0, one use and an end at most 20 minutes away (the API's Home
 *   session rule): `sessionNonce`.
 */
export function homeCommitmentNonce(signer: string, kind: unknown, commitment: unknown, now: number): Checked<ParsedHomeCommitment> {
  if (kind === 'identity') {
    if (!isObj(commitment) || !onlyKeys(commitment, ['homePublicKey', 'expiresAtMs', 'salt'])) return bad('commitment must be {homePublicKey, expiresAtMs, salt}');
    const { homePublicKey, expiresAtMs, salt } = commitment;
    if (!isBytes(homePublicKey, HOME_KEY_BYTES, HOME_KEY_BYTES)) return bad(`commitment.homePublicKey must be ${HOME_KEY_BYTES} bytes`);
    if (!isBytes(salt, HOME_SALT_BYTES, HOME_SALT_BYTES)) return bad(`commitment.salt must be ${HOME_SALT_BYTES} bytes`);
    if (!isU64(expiresAtMs) || expiresAtMs <= now || expiresAtMs > now + HOME_IDENTITY_MAX_LIFETIME_MS) return bad('commitment.expiresAtMs must be in the next 20 minutes');
    return { ok: true, value: { purpose: 'home', scopeId: null, nonce: homeNonce({ signer, homePublicKey: Uint8Array.from(homePublicKey), expiresAtMs, salt: Uint8Array.from(salt) }) } };
  }
  if (kind === 'derive') {
    const c = parseSessionCommitment(commitment, now);
    if (!c.ok) return c;
    if (c.value.keyIndex !== 0) return bad('commitment.keyIndex must be 0');
    if (c.value.maxUses !== 1) return bad('commitment.maxUses must be 1');
    if (c.value.expiresAtMs > now + HOME_SESSION_MAX_MS) return bad('commitment.expiresAtMs must be in the next 20 minutes');
    return { ok: true, value: { purpose: 'home_session', scopeId: c.value.scopeId, nonce: sessionNonceOf(signer, c.value) } };
  }
  return bad(`kind must be one of ${HOME_KINDS.join(', ')}`);
}

export interface ParsedCommitment {
  purpose: Purpose;
  scopeId: string;
  /** The token's nonce, computed here (null for auto_link: it depends on the chain state at minting). */
  nonce: string;
  /** The parsed session commitment (purpose `session` only, else null): its key and expiry seal the address (D438). */
  session: SessionCommitment | null;
  /**
   * `link_change` only: the action the commitment declares, which the nonce commits to and the code mail's first line
   * is picked from (so a mail can never read as one action while its token asks for another).
   */
  action?: LinkChangeAction;
  /**
   * The two removal actions only (`retire-root`, `cancel-retire-root`): the root being acted on, the actor's identity
   * key the commitment names (the caller checks it is this email identity's own) and the account's epoch.
   */
  removal?: { rootIk: string; actorIk: string; epoch: number };
}

/**
 * Checks `commitment` for a `start` purpose and computes that purpose's nonce. The email token is always the
 * email identity's: for `link_new` it is the new identity N (provider `email`), for `link_account` the account's active
 * identity A, for `link_change` the identity that cancels or unlinks.
 */
export function commitmentNonce(signer: string, purpose: unknown, commitment: unknown, now: number, maxMs: number = MAX_SESSION_MS): Checked<ParsedCommitment> {
  if (typeof purpose !== 'string' || !(START_PURPOSES as readonly string[]).includes(purpose)) return bad(`purpose must be one of ${START_PURPOSES.join(', ')}`);
  const p = purpose as Purpose;
  if (p === 'session') {
    const c = parseSessionCommitment(commitment, now, maxMs);
    if (!c.ok) return c;
    return { ok: true, value: { purpose: p, scopeId: c.value.scopeId, nonce: sessionNonceOf(signer, c.value), session: c.value } };
  }
  if (p === 'signup_backup') {
    // The sign-up's session (the fields of a `session` commitment) and the identity key of the passkey that signs up.
    // The nonce commits to both, so the token can only be this one sign-up's backup: no session opens with it (its
    // nonce isn't a session nonce) and no link route takes it (no other link nonce has this domain).
    if (!isObj(commitment) || !onlyKeys(commitment, ['scopeId', 'sessionPublicKey', 'expiresAtMs', 'keyIndex', 'maxUses', 'salt', 'passkeyIk'])) {
      return bad('commitment must be {scopeId, sessionPublicKey, expiresAtMs, keyIndex, maxUses, salt, passkeyIk}');
    }
    const { passkeyIk, ...session } = commitment;
    const s = parseSessionCommitment(session, now, maxMs);
    if (!s.ok) return s;
    if (!isIk(passkeyIk)) return bad('commitment.passkeyIk must be 64 lowercase hex characters');
    const sessionHash = sha256(sessionPreimage(signer, s.value));
    return { ok: true, value: { purpose: p, scopeId: s.value.scopeId, nonce: nonceOf(signupBackupPreimage(signer, s.value.scopeId, sessionHash, fromHex(passkeyIk))), session: null } };
  }
  if (!isObj(commitment)) return bad('commitment must be an object');
  const c = commitment;
  if (p === 'link_new') {
    if (!onlyKeys(c, ['scopeId', 'rootIk', 'epoch', 'salt'])) return bad('commitment must be {scopeId, rootIk, epoch, salt}');
    if (!isScopeId(c.scopeId) || !isIk(c.rootIk) || !isU64(c.epoch) || !isBytes(c.salt, 16, 64)) return bad('Malformed link_new commitment');
    return { ok: true, value: { purpose: p, scopeId: c.scopeId, nonce: nonceOf(linkNewPreimage(signer, c.scopeId, fromHex(c.rootIk), EMAIL_PROVIDER, c.epoch, Uint8Array.from(c.salt))), session: null } };
  }
  if (p === 'link_account') {
    if (!onlyKeys(c, ['scopeId', 'rootIk', 'newIk', 'epoch', 'salt'])) return bad('commitment must be {scopeId, rootIk, newIk, epoch, salt}');
    if (!isScopeId(c.scopeId) || !isIk(c.rootIk) || !isIk(c.newIk) || !isU64(c.epoch) || !isBytes(c.salt, 16, 64)) return bad('Malformed link_account commitment');
    return { ok: true, value: { purpose: p, scopeId: c.scopeId, nonce: nonceOf(linkAccountPreimage(signer, c.scopeId, fromHex(c.rootIk), fromHex(c.newIk), c.epoch, Uint8Array.from(c.salt))), session: null } };
  }
  // link_change
  if (!onlyKeys(c, ['scopeId', 'action', 'rootIk', 'memberIk', 'epoch', 'salt'])) return bad('commitment must be {scopeId, action, rootIk, memberIk, epoch, salt}');
  // The action is one of the four exact strings (lowercase ASCII, a hyphen): `Retire-root`, `retire_root` or a
  // trailing space is no action. The two removal actions exist from contract layout v7: `start` refuses them on an
  // older contract with this same message (handlers.ts), so an env below v7 answers exactly as before.
  if (!isScopeId(c.scopeId) || !(LINK_CHANGE_ACTIONS as readonly unknown[]).includes(c.action) || !isIk(c.rootIk) || !isIk(c.memberIk) || !isU64(c.epoch) || !isBytes(c.salt, 16, 64)) {
    return bad(MALFORMED_LINK_CHANGE);
  }
  const action = c.action as LinkChangeAction;
  return {
    ok: true,
    value: {
      purpose: p,
      scopeId: c.scopeId,
      nonce: nonceOf(linkChangePreimage(signer, c.scopeId, action, fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt))),
      session: null,
      action,
      ...(isRemovalAction(action) ? { removal: { rootIk: c.rootIk, actorIk: c.memberIk, epoch: c.epoch } } : {}),
    },
  };
}

/** The refusal of a `link_change` commitment that is not in its shape, or names an action this contract doesn't have. */
export const MALFORMED_LINK_CHANGE = 'Malformed link_change commitment';
