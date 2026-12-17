// Removing a passkey from its wallet: the API's part (docs/passkey-spec.md "Removing a passkey: the design of its own
// piece", section 6; D1005, the contract's part is D1013, layout v7). Four routes, each relaying one contract call
// from the session pool:
//
//   POST /v1/link/retire              {jwt, epoch, salt}            → retire_root         200 {result: {effectiveAtMs}, nearTx}
//   POST /v1/link/retire/cancel       {jwt, epoch, salt}            → cancel_retire_root  200 {result: null, nearTx}
//   POST /v1/home/link/retire/cancel  {jwt, epoch, salt, scopeId}   → cancel_retire_root  200 {result: null, nearTx, sharesRevoked}
//   POST /v1/home/link/retire         {jwt, epoch, salt, scopeId}   → retire_root         200 {result: {effectiveAtMs}, nearTx, sharesRevoked}
//
// The first two are the app's, called by Journear's vault and sign-in pages only (origins.ts), behind the app gate as
// `/v1/link/cancel` is. The last two are Passport Home's: a live Home sign-in (homeGate) stands in for the app.
//
// HOME'S REQUEST (the Tech Lead's decision of 2026-12-11, D1042, which supersedes D1005 question 6 and D1028 question
// 9 (a): the app's route needs an app key, and Home must not borrow one, D902). A backup of the wallet, signed in to
// Home with Google or email (an email proof only when the email issuer's own Home route minted it: `403
// not_home_proof` otherwise, D1046), asks to remove the wallet's passkey, one scope per request. What stands in for the app
// gate is the person, twice, as for Home's link cancel: the live Home sign-in, and a FRESH token of the same identity
// (provider and `sub`) whose nonce is the `retire-root` nonce for that one wallet, epoch and salt. A Home sign-in with
// a passkey can't ask here (`403 backup_only`), a passkey proof is not a body this route takes, a token of another
// account is `403 home_account_mismatch`, and a Google token must be for a shared Google client in force (never a
// scope's own client, never the exit client; `403 not_shared_client`). Everything after that is the app route's own
// code path (`removal`): the scope admitted, the contract not paused, the contract's rules from the chain now, one
// relay per proof, the account's link-change window and the wallet's 3 an hour and 6 a day, the shares ended, the
// directory synced, the issuer told. The contract can't tell which page a proof was made on (the spec says so); that
// Home asks only this way is kept here and in Home's page.
//
// `jwt` is the actor's proof, exactly what the contract takes: a backup's ID token (Google or email) whose `nonce` is
// the `link_change` nonce for the action, or the passkey's own ORDINARY proof, for `passkey:<scope_id>`, carrying the
// same nonce's 32 bytes. A registering proof is refused, and a `hana-home` proof never passes (its audience is not
// the scope's). Home's cancel takes the passkey's proof only; Home's request takes a backup's token only.
//
// OFF BELOW LAYOUT V7. `removalOn` is asked by the router before any of these routes is matched: `PASSKEYS` must be
// on and the contract must list `retire_delay_ms` in `get_config` (only v7 does). Otherwise the paths do not exist:
// the router answers its own `404 not_found`, for every method, exactly as before this file, and nothing is read
// beyond the cached `get_config` (not even that with `PASSKEYS` off), nothing is relayed and no notice is asked for.
//
// Stricter than the contract, in this order (each refusal relays nothing and costs no gas): the gate; the body's
// shape; the proof (login-token.ts or passkey/verify.ts, with the passkey brakes: the app's stop and the address's
// block); the token's client admitted for the scope and the contract not paused; the contract's own rules in its
// order, from the chain now (`precheckRemoval`); one relay per proof (`link-tokens`); the account's link-change
// window and the removal windows below; for a passkey proof, an open-relay slot (passkey/limits.ts).
//
// After a `retire_root` that succeeded the email issuer is told (`tellIssuer`), and it mails the wallet's other email
// sign-ins. The API holds no address and sends none: the issuer reads the account from the chain itself.
//
// After every relay that succeeded, request or cancel, the env-wide burst alarm counts it (removal-alarm.ts, D1060):
// a cancel by a different sign-in than the one that asked is a disputed one. Counting only, never a refusal.
//
// Address impact: none. No path or key derivation is touched.
//
// SECURITY: nothing here logs or returns a token, a proof, a `sub`, an identity key or a path. `(provider, sub)` comes
// only from a verified token or proof.
import { PASSKEY_PROVIDER, isPasskeyProofText, type VerifiedPasskeyProof } from '@hana-id/core/passkey';
import { GOOGLE_PROVIDER } from '@hana-id/jwks';
import type { App } from './apps.ts';
import { fromHex, hex } from './bytes.ts';
import { inBackground, syncAccount } from './directory/sync.ts';
import { EMAIL_PROVIDER } from './email-token.ts';
import type { Env } from './env.ts';
import { type Ctx, NOT_EXECUTED, type OwnerActionWindow, appGate, chainGate, chainGateResponse, checkClientScope, done, hitAll, lap, lapRelay, limiter, loginTokenRefusal, newCtx, reject, relayFailure } from './handlers.ts';
import { hanaOrgId } from './home/billing.ts';
import { homeGate } from './home/identity.ts';
import { readJson } from './http.ts';
import { type LinkRefusal, accountRootIk, checkKey } from './link-precheck.ts';
import { type AccountView, getAccount, getIdentity } from './link-views.ts';
import { LINK_CLAIM_MS, isEpoch, isSalt, linkRootWindow, revokeAccountShares } from './links.ts';
import { log } from './log.ts';
import { type LoginToken, verifyLoginToken } from './login-token.ts';
import { recalledPanic, requestKey } from './panic-cache.ts';
import { type RelaySlot, passkeyIpBlocked, passkeyStopped, reservePasskeyRelay } from './passkey/limits.ts';
import { relayOnPasskey } from './passkey/relay.ts';
import { passkeyLinksOn, passkeyRequestKey, verifyPasskeyLogin } from './passkey/verify.ts';
import { ALREADY_RELAYED } from './relayer-config.ts';
import type { RelayResult } from './relayer-key.ts';
import { relay } from './relayer-pool.ts';
import { countRemoval } from './removal-alarm.ts';
import { recordRemovalDue } from './removal-cutoff.ts';
import { identityKey, linkChangeNonce } from './session-crypto.ts';
import { beginUsage, finishUsageOnThrow } from './usage/event.ts';
import { MAX_BODY, isToken } from './validate.ts';
import { getConfig, isSharedClient } from './views.ts';

export const LINK_RETIRE_ENDPOINT = '/v1/link/retire';
export const LINK_RETIRE_CANCEL_ENDPOINT = '/v1/link/retire/cancel';
export const HOME_LINK_RETIRE_CANCEL_ENDPOINT = '/v1/home/link/retire/cancel';
export const HOME_LINK_RETIRE_ENDPOINT = '/v1/home/link/retire';
/** Passport Home's two removal routes (the router's list). */
export const HOME_RETIRE_ENDPOINTS: readonly string[] = [HOME_LINK_RETIRE_CANCEL_ENDPOINT, HOME_LINK_RETIRE_ENDPOINT];
export const RETIRE_ENDPOINTS: readonly string[] = [LINK_RETIRE_ENDPOINT, LINK_RETIRE_CANCEL_ENDPOINT];
export type RetireEndpoint = typeof LINK_RETIRE_ENDPOINT | typeof LINK_RETIRE_CANCEL_ENDPOINT;

/** The two `link_change` actions (the contract's `RETIRE_ACTION`, `CANCEL_RETIRE_ACTION`; `@hana-id/core` links.ts). */
export const RETIRE_ROOT_ACTION = 'retire-root';
export const CANCEL_RETIRE_ROOT_ACTION = 'cancel-retire-root';
export type RemovalAction = typeof RETIRE_ROOT_ACTION | typeof CANCEL_RETIRE_ROOT_ACTION;

/**
 * Limits. A request and a cancel count in the gate's per-address window for link changes
 * (`LINK_CHANGES_PER_IP_MINUTE`). A REQUEST also counts in the account's own link-change window (`linkRootWindow`,
 * shared with link cancels and unlinks, 10 a minute and 100 a day), as the design says, and, because each request
 * costs a notice mail and moves a 7-day clock:
 * - requests for one wallet: 3 an hour and 6 a day (`retire-root:<scope>:<root ik>`);
 * - requests across one app, and across Passport Home (its own count, no app): counted only (`passkey_removals_high`,
 *   an alarm line), never refused.
 *
 * A CANCEL must not be something the one who keeps asking can hold shut (security review of PR 332, finding 6, and
 * its re-review), so it shares nothing with what they can fill:
 * - it is counted per waiting removal, epoch and sign-in that cancels, 5 a day
 *   (`retire-cancel:<scope>:<root ik>:<requested_at_ms>:<epoch>:<actor ik>`), not per wallet and not in the shared
 *   link-change window. Per sign-in, because a cancel the API accepts can still be refused by the contract with the
 *   removal left waiting (a token within the API's 60 s of tolerated clock skew past its `exp`, TOKEN_EXP_SKEW_MS, is
 *   expired at the block's time; any other difference between this API's checks and the contract's does the same):
 *   whoever holds one sign-in could send five of those and, with one count for the removal, leave every other
 *   sign-in's cancel refused (security review of PR 334). Now they use up only their own five. Past 20 an hour for one
 *   wallet a log line says so (`passkey_removal_cancels_high`); it refuses nothing. A wallet-wide window could be used up by whoever sends
 *   removals straight to the contract (no API limit) and bursts good cancels through here each time; then one more
 *   removal would leave the owner's cancel refused. Per removal that can't happen: the count is reached only by good
 *   cancels of that very removal at that very epoch, the first of which, executed, ends it; a new removal, or the same
 *   one after the epoch moved, starts at zero. A cancel that was certainly not executed is taken back. (A refused hit
 *   is never counted: rate-limiter.ts `hit` counts only when every window has room.)
 * - the app's staff stop of passkey relays does not apply to it;
 * - a passkey proof's open-relay slot is taken from the wallet's own pool, not the app's (or Home's): other wallets'
 *   sign-ins can't fill it.
 * What still applies to a cancel by passkey, each of the caller's own address only: the address's block after refused
 * passkey proofs and the address's open-relay slots (both keep one address from making the relayer pay for proofs the
 * contract refuses).
 * Home's cancel counts 10 a minute per address and 5 a minute per Home key (homeGate), as Home's link cancel. Home's
 * request counts the same two, in windows of its own, and then everything a request counts above.
 */
export const REMOVALS_PER_ROOT_HOUR = 3;
export const REMOVALS_PER_ROOT_DAY = 6;
export const REMOVALS_PER_APP_HOUR = 20;
export const REMOVALS_PER_APP_DAY = 100;
export const CANCELS_PER_REMOVAL = 5;
/** Counting only (an alarm line, never a refusal): cancels relayed for one wallet in an hour. */
export const CANCELS_PER_ROOT_HOUR_ALARM = 20;
export const HOME_RETIRE_CANCEL_PER_IP_MINUTE = 10;
export const HOME_RETIRE_CANCEL_PER_KEY_MINUTE = 5;
/** Home's request with an email proof that isn't the issuer's Home route's own (D1046). */
export const HOME_PROOF_ONLY = 'not_home_proof';
/** The reverse: a token the issuer's Home route minted, sent to an app's removal route. */
export const HOME_PROOF_ONLY_IN_HOME = 'home_proof_only_in_home';
export const HOME_RETIRE_PER_IP_MINUTE = 10;
export const HOME_RETIRE_PER_KEY_MINUTE = 5;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const SCOPE_RE = /^[a-z0-9]{1,64}$/u;

/**
 * Whether removing a passkey exists in this env: the switch is on and the contract is layout v7. With the switch off
 * nothing is read. Throws when the switch is on and `get_config` can't be read (the router answers 502).
 */
export async function removalOn(env: Env): Promise<boolean> {
  return passkeyLinksOn(env);
}

const refused = (reason: string, error: string): LinkRefusal => ({ status: 422, code: 'link_refused', reason, error });
const unavailable: LinkRefusal = { status: 502, code: 'near_unavailable', error: 'Could not read the sign-in methods on chain' };

export interface RemovalChecked {
  root: { provider: string; sub: string };
  /** The root's identity key, hex. */
  rootIk: string;
  /** The actor's own identity key, hex. */
  actorIk: string;
  account: AccountView;
}

/**
 * `retire_root`'s and `cancel_retire_root`'s rules in the contract's order (retire.rs `removal_actor`, then each
 * method's own), from the chain now. `actor` is the verified proof's identity; its `nonce` is the base64url text of
 * the 32 bytes (a token's claim, or what a passkey proof carries).
 */
export async function precheckRemoval(env: Env, scopeId: string, action: RemovalAction, actor: LoginToken, epoch: number, salt: Uint8Array): Promise<LinkRefusal | RemovalChecked> {
  const [identity, account] = await Promise.all([getIdentity(env, scopeId, actor.provider, actor.sub), getAccount(env, scopeId, actor.provider, actor.sub)]);
  if (!(await checkKey(scopeId, { provider: actor.provider, sub: actor.sub, identity, account }))) return unavailable;
  const self = identity.key;
  // The actor's root: its account's, or itself when it is in no account.
  const rootIk = account ? await accountRootIk(scopeId, account) : identity.root ? hex(await identityKey(scopeId, identity.root.provider, identity.root.sub)) : self;
  const expected = await linkChangeNonce(env.SIGNER_ACCOUNT, scopeId, action, fromHex(rootIk), fromHex(self), epoch, salt);
  if (actor.nonce !== expected) return refused('link_mismatch', 'Link nonce doesn’t match');
  if ((account?.root.provider ?? actor.provider) !== PASSKEY_PROVIDER) return refused('not_a_passkey', 'Only a passkey can be removed from its wallet');
  // The actor is the root itself or an active member of its account (links.rs `assert_active_in`).
  if (self !== rootIk) {
    const member = account?.members.find((m) => m.key === self);
    if (!member || identity.status === 'own') return refused('not_in_account', 'Sign-in method is not in this account');
    if (identity.status === 'pending' || !member.active) return { status: 409, code: 'link_pending', error: 'Sign-in method link is pending' };
  }
  if (epoch !== (account?.epoch ?? 0)) return refused('stale_epoch', 'Wrong epoch');
  const removal = account?.retirement ?? null;
  if (removal?.inForce) return { status: 409, code: 'sign_in_removed', error: 'This sign-in was removed from its wallet' };
  if (action === RETIRE_ROOT_ACTION) {
    if (removal) return refused('removal_waiting', 'A removal is already waiting');
    // A wallet keeps one way in: the passkey is removed only while a backup is active.
    if (!account || !account.members.some((m) => m.active)) return refused('last_sign_in', 'A wallet must keep one sign-in');
  } else if (!removal) {
    return refused('no_removal', 'No removal is waiting');
  }
  // `account` is non-null on both paths above (a removal needs one; so does an active backup).
  if (!account) return refused('no_removal', 'No removal is waiting');
  return { root: account.root, rootIk, actorIk: self, account };
}

export type RemovalBody = { jwt: string; epoch: number; salt: number[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
/** A token or a passkey proof's text (its outer shape only; passkey/verify.ts reads it). */
const isProof = (v: unknown): v is string => isToken(v) || (typeof v === 'string' && isPasskeyProofText(v));

/**
 * Exactly `{jwt, epoch, salt}` (with `scopeId` for Home), well formed; an error otherwise. `proof`: what `jwt` may be:
 * an app route takes a token or a passkey proof, Home's cancel a passkey proof only, Home's request a token only.
 */
export function toRemovalBody(body: unknown, home: boolean, proof: 'any' | 'passkey' | 'token' = home ? 'passkey' : 'any'): (RemovalBody & { scopeId?: string }) | { error: string } {
  if (!isObj(body)) return { error: 'Body must be a JSON object' };
  const fields = home ? ['jwt', 'epoch', 'salt', 'scopeId'] : ['jwt', 'epoch', 'salt'];
  if (!onlyKeys(body, fields)) return { error: `Body must be {${fields.map((f) => `"${f}"`).join(', ')}}` };
  const { jwt, epoch, salt, scopeId } = body;
  if (proof === 'passkey' ? !(typeof jwt === 'string' && isPasskeyProofText(jwt)) : proof === 'token' ? !isToken(jwt) : !isProof(jwt)) {
    return { error: proof === 'passkey' ? 'jwt must be a passkey proof' : proof === 'token' ? 'jwt must be an ID token' : 'jwt must be an ID token or a passkey proof' };
  }
  if (!isEpoch(epoch)) return { error: 'epoch must be a u64' };
  if (!isSalt(salt)) return { error: 'salt must be 16 to 64 bytes' };
  if (home && (typeof scopeId !== 'string' || !SCOPE_RE.test(scopeId))) return { error: 'scopeId must be 1 to 64 lower-case letters or digits' };
  return { jwt: jwt as string, epoch, salt, ...(home ? { scopeId: scopeId as string } : {}) };
}

/**
 * The limits (see above). `waiting`: for a cancel, the removal it cancels and the epoch it was read at. A refusal is
 * the answer; else `undo` takes the cancel's count back (for a relay that certainly did not execute; nothing for a
 * request, as for every link change).
 */
async function removalLimits(env: Env, ctx: Ctx, scopeId: string, rootIk: string, action: RemovalAction, waiting: { requestedAtMs: number; epoch: number; actorIk: string } | null, appId: string | null, now: number): Promise<Response | { undo: () => Promise<void> }> {
  const windows: OwnerActionWindow[] =
    action === RETIRE_ROOT_ACTION || !waiting
      ? [
          linkRootWindow(scopeId, rootIk, false),
          {
            subject: `retire-root:${scopeId}:${rootIk}`,
            label: 'removal requests per wallet',
            limits: [
              { name: 'hour', windowMs: HOUR, max: REMOVALS_PER_ROOT_HOUR },
              { name: 'day', windowMs: DAY, max: REMOVALS_PER_ROOT_DAY },
            ],
          },
        ]
      : [
          // A cancel's own count, per waiting removal and epoch: nothing anyone can use up while there is still
          // something to cancel (see the limits above).
          {
            subject: `retire-cancel:${scopeId}:${rootIk}:${waiting.requestedAtMs}:${waiting.epoch}:${waiting.actorIk}`,
            label: 'cancels of this removal by this sign-in',
            limits: [{ name: 'day', windowMs: DAY, max: CANCELS_PER_REMOVAL }],
          },
        ];
  const cancel = action === CANCEL_RETIRE_ROOT_ACTION;
  try {
    const hit = await hitAll(env, windows, ctx.requestId, ctx.endpoint, now);
    if (hit) return reject(ctx, 429, 'rate_limited', `Rate limit exceeded (${hit.window.label} per ${hit.limit.replace(/^change:/u, '')})`, { 'retry-after': String(hit.retryAfterS) });
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  if (action === RETIRE_ROOT_ACTION) {
    // Counting only: one app's removals (or Passport Home's, counted on their own) never refuse another wallet's.
    try {
      const hit = await limiter(env, appId ? `app:${appId}:removals` : 'home:removals').hit(
        [
          { name: 'hour', windowMs: HOUR, max: REMOVALS_PER_APP_HOUR },
          { name: 'day', windowMs: DAY, max: REMOVALS_PER_APP_DAY },
        ],
        now,
      );
      if (!hit.ok) log({ event: 'passkey_removals_high', requestId: ctx.requestId, ...(appId ? { appId } : {}), endpoint: ctx.endpoint, code: hit.limit }, 'error');
    } catch {
      // A limiter failure never refuses here.
    }
  }
  if (cancel) {
    // Counting only: many cancels for one wallet is someone fighting over it, or a difference between this API and the
    // contract. Never a refusal: a wallet-wide number must not be something anyone can use up.
    try {
      const hit = await limiter(env, `retire-cancel-alarm:${scopeId}:${rootIk}`).hit([{ name: 'hour', windowMs: HOUR, max: CANCELS_PER_ROOT_HOUR_ALARM }], now);
      if (!hit.ok) log({ event: 'passkey_removal_cancels_high', requestId: ctx.requestId, endpoint: ctx.endpoint, ...(appId ? { appId } : {}), code: hit.limit }, 'error');
    } catch {
      // A limiter failure never refuses here.
    }
  }
  return {
    undo: async () => {
      if (!cancel) return;
      for (const w of windows) {
        try {
          await limiter(env, w.subject).unhit(w.limits, now);
        } catch {
          log({ event: 'rate_limit_unhit_failed', requestId: ctx.requestId, endpoint: ctx.endpoint }, 'warn');
        }
      }
    },
  };
}

/**
 * Tells the email issuer that a removal was relayed for the wallet rooted at the passkey `rootSub` in `scopeId`, so
 * it mails the wallet's other active email sign-ins (the issuer's POST /v1/email/removal-notice, reached only through
 * this Worker's binding). The issuer reads the account from the chain itself: this carries no address and no member.
 * Never throws; the outcome is one log line (no `sub`).
 */
export async function tellIssuer(env: Env, scopeId: string, rootSub: string, at: { requestId: string; endpoint: string; appId?: string }): Promise<void> {
  const line = (code: string, level: 'info' | 'error'): void => log({ event: 'removal_notice_asked', requestId: at.requestId, endpoint: at.endpoint, ...(at.appId ? { appId: at.appId } : {}), code }, level);
  const issuer = env.EMAIL_ISSUER;
  if (!issuer) return line('no_issuer_binding', 'error');
  try {
    const res = await issuer.fetch('https://email-issuer.internal/v1/email/removal-notice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scopeId, rootSub }) });
    await res.body?.cancel();
    line(res.status === 202 ? 'ok' : `issuer_${res.status}`, res.status === 202 ? 'info' : 'error');
  } catch {
    line('issuer_unreachable', 'error');
  }
}

interface RemovalRequest {
  action: RemovalAction;
  scopeId: string;
  body: RemovalBody;
  /** The app the request came through; null for Passport Home. */
  app: App | null;
  /** Home only: a refused proof answers 403, never 401 (on a Home route 401 means Home's own sign-in ended). */
  home: boolean;
  /**
   * Home's request only: who is signed in to Home (homeGate's verified identity). The proof must be a token of this
   * same identity, and a Google one for a shared Google client in force.
   */
  asker?: { provider: string; sub: string };
}

/**
 * D1060: whether the burst alarm counts a relay's result: a success, and any failure that may have executed (a
 * timeout or a NEAR error after the transaction was sent). Not a relay certainly not executed (`NOT_EXECUTED`, or one
 * never sent), the contract's own refusal (`contract_rejected`: it executed and changed nothing), or one already
 * relayed (that one was counted).
 */
export function alarmCounts(result: RelayResult): boolean {
  if (result.ok) return true;
  return !(NOT_EXECUTED.has(result.code) || result.notSent === true || result.code === 'contract_rejected' || result.code === ALREADY_RELAYED);
}

/** Everything after the gate and the body: the proof, the chain, the limits, the relay and what follows it. */
async function removal(request: Request, env: Env, ctx: Ctx, exec: ExecutionContext | undefined, now: number, r: RemovalRequest): Promise<Response> {
  const { requestId } = ctx;
  const { action, scopeId, body, app } = r;
  const salt = Uint8Array.from(body.salt);

  // The proof.
  let actor: LoginToken;
  let passkey: VerifiedPasskeyProof | null = null;
  let pairWasInForce = false;
  // Home's request is never a passkey's (`toRemovalBody` has already refused the shape; kept here too).
  if (r.asker && isPasskeyProofText(body.jwt)) return reject(ctx, 400, 'bad_request', 'jwt must be an ID token');
  if (isPasskeyProofText(body.jwt)) {
    // The app's stop and this address's block first, before anything is read from the chain (as a passkey sign-in).
    // A cancel is not held by the app's stop: stopping a removal must not wait on a brake set for sign-ins.
    if (app && action === RETIRE_ROOT_ACTION) {
      try {
        if (await passkeyStopped(env.DB, app.id, now)) return reject(ctx, 503, 'passkey_relays_stopped', 'Passkey sign-in is paused for this app, try again later or use another way to sign in');
      } catch {
        return reject(ctx, 503, 'config_unavailable', 'App config is unavailable, try again');
      }
    }
    try {
      if (await passkeyIpBlocked(env, request, now)) return reject(ctx, 429, 'rate_limited', 'Too many passkey sign-ins were refused, try again later');
    } catch {
      return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
    }
    // The nonce is compared below (`precheckRemoval`): it commits to the proof's own identity key.
    const proved = await verifyPasskeyLogin(env, body.jwt, now, { scopeId, nonce: null });
    if (!proved.ok) return loginTokenRefusal(ctx, r.home && proved.status === 401 ? { ...proved, status: 403 } : proved);
    // Only an ordinary proof: a registering one sets a passkey up and is never an account proof.
    if (proved.proof.form !== 'ordinary') return done(ctx, 422, { error: 'A registering proof is not accepted here', code: 'link_refused', reason: 'registering_proof' });
    passkey = proved.proof;
    pairWasInForce = proved.pairInForce;
    actor = proved.token;
  } else {
    // A backup's token, whatever the app's login methods say (as every removal: links.ts, review L6).
    const verified = await verifyLoginToken(env, body.jwt, now, { ...(app ? { appId: app.id } : {}), exec, anyLoginMethod: true });
    // On a Home route a refused proof is 403 with its code: 401 there means Home's own sign-in ended (D902).
    if (!verified.ok) return loginTokenRefusal(ctx, r.home && verified.status === 401 ? { ...verified, status: 403 } : verified);
    if (verified.token.nonce === null) return reject(ctx, 400, 'nonce_mismatch', 'The ID token has no nonce');
    actor = verified.token;
    // A token the issuer's Home route minted is Home's own (D1046): the app's route never takes it, whatever app
    // gate it came through (review of PR 366). Home's page sends it to Home's route only.
    if (!r.home && actor.homeRetire === true) return reject(ctx, 403, HOME_PROOF_ONLY_IN_HOME, 'A code Passport Home sent removes a passkey only in Passport Home');
    if (r.asker) {
      // The same identity as the Home sign-in (`sub` is global): one Home user can never ask with another's proof.
      if (actor.provider !== r.asker.provider || actor.sub !== r.asker.sub) return reject(ctx, 403, 'home_account_mismatch', 'Sign in as the same account you used in Home');
      // An email proof: only one the issuer's Home route minted for this very purpose (its signed `jti` carries the
      // mark, D1046). A `retire-root` token asked for through an app's key is that app's: taken here it would have
      // skipped the app's gate (its key, its origin, its stop), so it is refused whatever its nonce says.
      if (actor.provider === EMAIL_PROVIDER && actor.homeRetire !== true) return reject(ctx, 403, HOME_PROOF_ONLY, 'Passport Home asks to remove a passkey only with a code it sent itself');
      // A Google proof: a shared Google client in force, never a scope's own client and never the exit client (as
      // Home's link cancel, D902). An email proof's audience is the scope's own email client, checked just below.
      if (actor.provider === GOOGLE_PROVIDER) {
        let shared: boolean;
        try {
          shared = isSharedClient(await getConfig(env), actor.provider, actor.aud, now);
        } catch {
          return reject(ctx, 502, 'near_unavailable', 'Could not read the shared clients');
        }
        if (!shared) return reject(ctx, 403, 'not_shared_client', 'Passport Home asks to remove a passkey only with the shared Google sign-in');
      }
    }
    let scope: Awaited<ReturnType<typeof checkClientScope>>;
    try {
      scope = await checkClientScope(env, actor.provider, actor.aud, scopeId, now, exec);
    } catch {
      return reject(ctx, 502, 'near_unavailable', 'Could not read the app registry');
    }
    if (scope) return reject(ctx, scope.status, scope.code, scope.error);
  }
  // Both methods panic while the contract is paused; a token's key must be active.
  const gov = await chainGate(env, actor.kid === null ? null : { provider: actor.provider, kid: actor.kid }, requestId);
  if (gov) return chainGateResponse(ctx, gov);

  // The contract's own rules, from the chain now.
  let checked: LinkRefusal | RemovalChecked;
  try {
    checked = await precheckRemoval(env, scopeId, action, actor, body.epoch, salt);
  } catch {
    checked = unavailable;
  }
  if ('status' in checked) return done(ctx, checked.status, { error: checked.error, code: checked.code, ...(checked.reason ? { reason: checked.reason } : {}) });
  const { root, rootIk, actorIk, account } = checked;
  lap(ctx, 'checks');

  const call = { method: action === RETIRE_ROOT_ACTION ? 'retire_root' : 'cancel_retire_root', args: { scope_id: scopeId, jwt: body.jwt, epoch: body.epoch, salt: body.salt } };
  const panicKey = passkey ? await passkeyRequestKey(call.method, scopeId, passkey) : await requestKey(call.method, call.args);
  const recalled = recalledPanic(panicKey);
  if (recalled) return done(ctx, recalled.status, { error: recalled.error, code: recalled.code });

  // One relay per proof across isolates and routes (the claim the link routes use): a second copy can only fail on
  // chain (the first moves the epoch the nonce commits to). Released when the relay certainly didn't execute.
  const claim = await requestKey('link-tokens', { tokens: [body.jwt] });
  const claims = limiter(env, 'link-tokens');
  try {
    if (!(await claims.reserve(claim, now + LINK_CLAIM_MS))) return reject(ctx, 409, 'link_in_flight', 'This link request was already sent; wait for its answer');
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  const unclaim = async (): Promise<void> => {
    try {
      await claims.release(claim);
    } catch {
      log({ event: 'link_claim_release_failed', requestId, endpoint: ctx.endpoint }, 'warn');
    }
  };
  const waiting = action === CANCEL_RETIRE_ROOT_ACTION && account.retirement ? { requestedAtMs: account.retirement.requestedAtMs, epoch: account.epoch, actorIk } : null;
  const limited = await removalLimits(env, ctx, scopeId, rootIk, action, waiting, app?.id ?? null, now);
  if (limited instanceof Response) {
    await unclaim();
    return limited;
  }

  // A passkey proof's relay takes an open-relay slot for this address and this app (the existing brake), given back
  // unless the contract refuses a proof this API verified.
  let slot: Extract<RelaySlot, { ok: true }> | null = null;
  if (passkey) {
    let taken: RelaySlot;
    try {
      // A request: the app's pool, as a sign-in. A cancel: the wallet's own pool, which no other wallet's relays fill.
      const pool = app && action === RETIRE_ROOT_ACTION ? app : { id: `retire-cancel:${scopeId}:${rootIk}` };
      taken = await reservePasskeyRelay(env, request, pool, requestId);
    } catch {
      await unclaim();
      await limited.undo();
      return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
    }
    if (!taken.ok) {
      await unclaim();
      await limited.undo();
      const error = taken.limit === 'ip' ? 'Too many passkey sign-ins from this network at once, try again shortly' : 'Too many passkey sign-ins for this app at once, try again shortly';
      return done(ctx, 429, { error, code: 'rate_limited', reason: 'passkey_busy' }, { 'retry-after': '5' });
    }
    slot = taken;
  }

  // Home's routes: from here on every outcome is one usage event, as Home's link cancel (D585: Home has no app gate,
  // and a refusal before the relay costs no gas and is nobody's failure to bill). The gas is Journear's own.
  if (r.home) beginUsage(ctx, { orgId: hanaOrgId(env), appId: null, scopeId, exec });
  // A passkey proof's relay settles its slot and any refusal of a proof this API verified (passkey/relay.ts).
  const result: RelayResult = slot && passkey ? await relayOnPasskey(env, request, exec, { requestId, endpoint: ctx.endpoint }, call, { slot, proof: passkey, pairWasInForce, app }) : await relay(env, 'session', call, requestId);
  lapRelay(ctx, result);
  if (!result.ok && NOT_EXECUTED.has(result.code)) {
    await unclaim();
    await limited.undo();
  }
  // D1060: the env-wide burst alarm counts every request and cancel relayed here that executed or may have (an unknown
  // outcome counts: review of PR 390), a cancel by another sign-in than the one that asked as disputed too
  // (removal-alarm.ts). Counting only, in the background: never a refusal, and the answer is the same.
  if (alarmCounts(result)) {
    const disputed = action === CANCEL_RETIRE_ROOT_ACTION && !!account.retirement && account.retirement.requestedBy.toLowerCase() !== actorIk.toLowerCase();
    await inBackground(exec, () => countRemoval(env, { action: action === RETIRE_ROOT_ACTION ? 'request' : 'cancel', disputed, requestId, endpoint: ctx.endpoint }, now));
  }
  if (!result.ok) return relayFailure(ctx, env, result, panicKey);

  // As every link change: the account's vault shares end in every app of the scope, so its devices sign in again
  // (and meet the waiting removal, or its end, before the wallet opens).
  const sharesRevoked = await revokeAccountShares(env, scopeId, root, { requestId, endpoint: ctx.endpoint, ...(app ? { appId: app.id } : {}) });
  // The wallet directory (D314): the account as the chain has it now. A passkey's proof lends no `sub` here; the root
  // row is written from the chain's own answer, a passkey root's with its `sub` (D1047).
  const known = actor.provider === PASSKEY_PROVIDER ? [] : [{ provider: actor.provider, sub: actor.sub }];
  await inBackground(exec, () => syncAccount(env, scopeId, root, known, { requestId, endpoint: ctx.endpoint, ...(app ? { appId: app.id } : {}) }));
  if (action === RETIRE_ROOT_ACTION) {
    // The notices: the issuer mails the wallet's other email sign-ins. In the background; the answer never waits.
    await inBackground(exec, () => tellIssuer(env, scopeId, root.sub, { requestId, endpoint: ctx.endpoint, ...(app ? { appId: app.id } : {}) }));
    const at = result.result;
    if (!Number.isSafeInteger(at)) return done(ctx, 502, { error: 'The contract returned no removal time', code: 'bad_contract_result', nearTx: result.nearTx });
    // D1162 part A: when the removal takes force the cron ends the shares opened during the wait (removal-cutoff.ts).
    // Best effort, as the revoke above: a failure is logged and the answer is the same.
    await recordRemovalDue(env, { scopeId, rootIk, root, dueAt: at as number }, { requestId, endpoint: ctx.endpoint, ...(app ? { appId: app.id } : {}) });
    return done(ctx, 200, { result: { effectiveAtMs: at }, nearTx: result.nearTx, ...(r.home ? { sharesRevoked } : {}) });
  }
  return done(ctx, 200, { result: null, nearTx: result.nearTx, ...(r.home ? { sharesRevoked } : {}) });
}

export async function handleRetireEndpoint(request: Request, env: Env, endpoint: RetireEndpoint, requestId: string, exec?: ExecutionContext, now: number = Date.now()): Promise<Response> {
  const ctx = newCtx(env, requestId, endpoint, request);
  try {
    const gate = await appGate(request, env, ctx, 'link-change');
    if (!gate.ok) return gate.response;
    const { app } = gate;
    beginUsage(ctx, { orgId: app.org_id, appId: app.id, scopeId: app.scope_id, exec });
    const parsed = await readJson(request, MAX_BODY);
    if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
    const body = toRemovalBody(parsed.body, false);
    if ('error' in body) return reject(ctx, 400, 'bad_request', body.error);
    return await removal(request, env, ctx, exec, now, { action: endpoint === LINK_RETIRE_ENDPOINT ? RETIRE_ROOT_ACTION : CANCEL_RETIRE_ROOT_ACTION, scopeId: app.scope_id, body, app, home: false });
  } catch (err) {
    finishUsageOnThrow(ctx);
    throw err;
  }
}

/**
 * POST /v1/home/link/retire/cancel: Passport Home keeps a passkey. The gate is a live Home sign-in (Origin, the
 * per-address minute, the Home token, its key's signature over this exact body, a counter used once); the authority
 * is the passkey's own ordinary proof for `passkey:<scopeId>` with the `cancel-retire-root` nonce, the same bytes as
 * a cancel from an app's window. Home's own sign-in is never that proof (its audience is `hana-home`, which the
 * verifier refuses here). A request is `handleHomeRetire`'s, never this route's.
 */
export async function handleHomeRetireCancel(request: Request, env: Env, requestId: string, exec?: ExecutionContext, now: number = Date.now()): Promise<Response> {
  const ctx = newCtx(env, requestId, HOME_LINK_RETIRE_CANCEL_ENDPOINT, request);
  try {
    const gate = await homeGate(request, env, ctx, { ipPerMinute: HOME_RETIRE_CANCEL_PER_IP_MINUTE, keyPerMinute: HOME_RETIRE_CANCEL_PER_KEY_MINUTE, window: 'retire-cancel', passkeyBrake: true }, now);
    if (!gate.ok) return gate.response;
    lap(ctx, 'identity');
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(gate.body));
    } catch {
      return reject(ctx, 400, 'bad_request', 'Body must be JSON');
    }
    const body = toRemovalBody(parsed, true);
    if ('error' in body) return reject(ctx, 400, 'bad_request', body.error);
    const scopeId = body.scopeId as string;
    return await removal(request, env, ctx, exec, now, { action: CANCEL_RETIRE_ROOT_ACTION, scopeId, body: { jwt: body.jwt, epoch: body.epoch, salt: body.salt }, app: null, home: true });
  } catch (err) {
    finishUsageOnThrow(ctx);
    throw err;
  }
}

/**
 * POST /v1/home/link/retire (D1042, D1046): a backup of a passkey's wallet, signed in to Passport Home with Google
 * or email, asks to remove that passkey, for one scope. Stricter than the contract and than the app's route, in this order (each
 * refusal relays nothing and costs no gas):
 *   1. the gate (homeGate): Origin, the per-address minute, the Home token, its key's signature over this exact body,
 *      the per-key minute, a counter used once;
 *   2. the Home sign-in is a Google or an email one: a passkey is `403 backup_only` (it asks in its app's own window);
 *   3. the body's shape, exactly `{jwt, epoch, salt, scopeId}`, `jwt` a token (a passkey proof is not this route's);
 *   4. the proof: genuine and unexpired, with a nonce; refused with 403 and its code, never 401;
 *   5. the proof is the same identity as Home's sign-in (`403 home_account_mismatch`); an email proof is one the
 *      email issuer's Home route minted (`403 not_home_proof`: a token an app's code flow gave is that app's, D1046);
 *   6. a Google proof's audience is a shared Google client in force (`403 not_shared_client`); the audience is
 *      admitted for this scope; the contract is not paused and the token's key is active;
 *   7. the contract's rules from the chain now, in its order (`precheckRemoval`): the `retire-root` nonce for this
 *      wallet's root, this identity, this epoch and this salt; the wallet's own sign-in is a passkey; this identity is
 *      an active member of it; no removal waits or is in force; a backup is active;
 *   8. one relay per proof, the account's link-change window, the wallet's 3 an hour and 6 a day.
 * Then one `retire_root` from the session pool, and what follows every removal request: the account's vault shares
 * ended in every app of the scope, the directory synced, the issuer told (the notice mails). One usage event for
 * each request that reached the relay, for Journear's own org (no app, no partner billed), of the ledger's kind
 * `home_link_retire` (migrations-usage 0013).
 */
export async function handleHomeRetire(request: Request, env: Env, requestId: string, exec?: ExecutionContext, now: number = Date.now()): Promise<Response> {
  const ctx = newCtx(env, requestId, HOME_LINK_RETIRE_ENDPOINT, request);
  try {
    const gate = await homeGate(request, env, ctx, { ipPerMinute: HOME_RETIRE_PER_IP_MINUTE, keyPerMinute: HOME_RETIRE_PER_KEY_MINUTE, window: 'retire' }, now);
    if (!gate.ok) return gate.response;
    lap(ctx, 'identity');
    const { provider, sub } = gate.identity;
    if (provider !== GOOGLE_PROVIDER && provider !== EMAIL_PROVIDER) return reject(ctx, 403, 'backup_only', 'Passport Home asks to remove a passkey only for a backup sign-in');
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(gate.body));
    } catch {
      return reject(ctx, 400, 'bad_request', 'Body must be JSON');
    }
    const body = toRemovalBody(parsed, true, 'token');
    if ('error' in body) return reject(ctx, 400, 'bad_request', body.error);
    const scopeId = body.scopeId as string;
    return await removal(request, env, ctx, exec, now, { action: RETIRE_ROOT_ACTION, scopeId, body: { jwt: body.jwt, epoch: body.epoch, salt: body.salt }, app: null, home: true, asker: { provider, sub } });
  } catch (err) {
    finishUsageOnThrow(ctx);
    throw err;
  }
}
