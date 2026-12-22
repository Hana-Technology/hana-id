// The explicit link relays (docs/email-login-spec.md "API changes", "Explicit linking", "Unlink and cancel"): from the
// vault or the auth origin's pages (never a partner page), relayed through the session pool like logins, each with its
// own per-IP and per-app limits (adding and removing apart, so a flood of adds can never block a cancel):
//
//   POST /v1/link         {accountJwt, newJwt, epoch, salt, noGoogleHere?} → link_identity 200 {result: {effectiveAtMs}, nearTx}
//   POST /v1/link/cancel  {jwt, memberKey, epoch, salt}        → cancel_link     200 {result: null, nearTx}
//   POST /v1/link/unlink  {jwt, memberKey, epoch, salt}        → unlink_identity 200 {result: null, nearTx}
//
// Every token is verified (Google or email, login-token.ts) and must be a client of the app's scope; every nonce and
// state rule the contract checks is prechecked from the API's own chain reads (link-precheck.ts), so a malformed,
// replayed or stale request costs no gas. After a success the account's vault shares in the scope are revoked, so the
// account's other devices sign in again and see the change. No token, sub or identity key is ever logged.
//
// ONE WALLET PER PERSON (one-wallet.ts): an add goes through the same check as a login that opens a new wallet, in every
// state of the switch: the added sign-in's address may already lead to another wallet through the person's other method.
// While the check decides, the account's side must have a wallet already: an account without one that holds a waiting
// link would open its wallet later, by the added sign-in, when the address may have got another one. Nothing here ever
// says "has a wallet" of the added sign-in: its link waits a day, and the hourly job says so once it has started.
//
// A PASSKEY as the account's side or the actor (docs/passkey-spec.md piece 6, P5-b; the contract takes one since
// layout v7, D1013: `accountJwt` of `/v1/link`, `jwt` of `/v1/link/cancel` and `/unlink`). Its ORDINARY proof for
// `passkey:<scope_id>`, carrying the 32 bytes of the same nonce a token would carry, is checked as retire.ts checks
// one, with the passkey brakes: the address's block, then `passkey/verify.ts` (the nonce is compared in the precheck:
// it commits to the proof's own identity key, known once the proof is verified), then an open-relay slot, the relay
// settled as a sign-in's (passkey/relay.ts). A registering proof is refused, and a `hana-home` proof never passes (its
// audience is not the scope's). `newJwt` stays a token: no contract method takes a passkey as the new side.
//   - `/v1/link` (an add, like a sign-in; D1031): only for an app whose `login_methods` names `passkey`, as an email token
//     needs `email` there (P5-a: the scope's passkey client being in force is not the app opting in); the app's
//     passkey stop applies; the slot comes from the app's pool.
//   - `/v1/link/cancel`, `/unlink` (removals): ungated, as an email token is here (review L6) and as retire.ts is, so a
//     hostile link can be cancelled and a hostile backup removed after a partner turns passkeys off; the app's stop
//     does not hold them (stopping a removal must not wait on a brake set for sign-ins); the slot comes from the
//     wallet's own pool, which no other wallet's relays fill.
// OFF unless `PASSKEYS` is on and the contract is layout v7 (`passkeyLinksOn`, as retire.ts's routes): otherwise a passkey proof is not
// a token, so the body is refused exactly as before (`400 bad_request`, today's words), and nothing is read for it.
import { PASSKEY_PROVIDER, isPasskeyProofText, type VerifiedPasskeyProof } from '@hana-id/core/passkey';
import { type Ctx, type OwnerActionWindow, appGate, chainGate, chainGateResponse, checkClientScope, done, hitAll, lap, lapRelay, limiter, loginTokenRefusal, newCtx, reject, relayFailure, settle, timed } from './handlers.ts';
import { recalledPanic, requestKey } from './panic-cache.ts';
import type { Limit } from './rate-limiter.ts';
import { beginUsage, finishUsageOnThrow } from './usage/event.ts';
import type { App } from './apps.ts';
import { fromHex, hex, sha256 } from './bytes.ts';
import { inBackground, syncAccount } from './directory/sync.ts';
import { isJsonForm } from './email-token.ts';
import { countEmailUsage } from './email-usage.ts';
import { countLinkUsage } from './link-usage.ts';
import type { Env } from './env.ts';
import { readJson } from './http.ts';
import { type LinkRefusal, accountRootIk, checkKey, roomFor } from './link-precheck.ts';
import { type AccountView, type IdentityView, getAccount, getIdentity, parseIdentity } from './link-views.ts';
import { log } from './log.ts';
import { type LoginToken, verifyLoginToken } from './login-token.ts';
import { appLoginMethods } from './login-methods.ts';
import { RpcHealth, VIEW_TIMEOUT_MS, nearRpcEndpoint, rpcEndpoints } from './near/rpc.ts';
import { NewWalletAttempt, newWalletRefusal, readSwitch, signInToMark } from './one-wallet.ts';
import { type RelaySlot, passkeyIpBlocked, passkeyStopped, reservePasskeyRelay } from './passkey/limits.ts';
import { relayOnPasskey } from './passkey/relay.ts';
import { passkeyLinksOn, passkeyRequestKey, passkeysOn, verifyPasskeyLogin } from './passkey/verify.ts';
import type { RelayResult } from './relayer-key.ts';
import { type PoolRelayResult, relay } from './relayer-pool.ts';
import { identityKey, linkAccountNonce, linkChangeNonce, linkNewNonce } from './session-crypto.ts';
import { noWalletYet } from './session-standing.ts';
import { MAX_BODY, isPasskeyProofShape, isToken } from './validate.ts';
import { cutOffSql } from './vault/floor-sql.ts';
import { BLANK_SHARE } from './vault/shares.ts';
import { getConfig } from './views.ts';

export const LINK_ENDPOINT = '/v1/link';
export const LINK_CANCEL_ENDPOINT = '/v1/link/cancel';
export const LINK_UNLINK_ENDPOINT = '/v1/link/unlink';
export const LINK_ENDPOINTS: readonly string[] = [LINK_ENDPOINT, LINK_CANCEL_ENDPOINT, LINK_UNLINK_ENDPOINT];
export type LinkEndpoint = typeof LINK_ENDPOINT | typeof LINK_CANCEL_ENDPOINT | typeof LINK_UNLINK_ENDPOINT;

/**
 * Limits (provisional, to measure on sandbox-dev; D232, D250). Adds and removals (cancel, unlink) never share a window.
 * - Per IP and app, per minute (in the gate): 5 adds, 10 removals.
 * - Per account root (the account the change is for, `link-root:<scope>:<root ik>`), so one account's traffic never
 *   uses up another's: 3 adds a minute and 20 a day; 10 removals a minute and 100 a day.
 * - Per app: 30 adds a minute and 1000 a day, refused above. Removals are counted on the same kind of windows but
 *   never refused there (a log line `link_changes_high` is the alarm): a cancel of a malicious pending link must never
 *   wait on other users' traffic.
 * - Across every app, a daily ceiling on adds (`link-global`), the session pool's spend bound for links (D252). It
 *   bounds removals too, which can only follow adds.
 * The contract alarms at 50 new links per scope and hour (D200), so a normal app is far below these.
 */
export const LINK_ADDS_PER_IP_MINUTE = 5;
export const LINK_CHANGES_PER_IP_MINUTE = 10;
export const LINK_ADDS_PER_ROOT_MINUTE = 3;
export const LINK_ADDS_PER_ROOT_DAY = 20;
export const LINK_CHANGES_PER_ROOT_MINUTE = 10;
export const LINK_CHANGES_PER_ROOT_DAY = 100;
export const LINK_ADDS_PER_APP_MINUTE = 30;
export const LINK_ADDS_PER_APP_DAY = 1000;
export const LINK_CHANGES_PER_APP_MINUTE = 60;
export const LINK_CHANGES_PER_APP_DAY = 2000;
export const LINK_ADDS_GLOBAL_DAY = 5000;
/** How long a relayed request's tokens stay claimed (`link-tokens`): an email token's lifetime. */
export const LINK_CLAIM_MS = 600_000;
/** Relay failures after which the transaction certainly did not execute (handlers.ts NOT_EXECUTED): the claim goes. */
const NOT_EXECUTED: ReadonlySet<string> = new Set(['method_not_allowed', 'relayer_unconfigured', 'near_unavailable', 'near_rejected', 'relayer_busy']);
/**
 * Vault shares revoked after a link change are those of the account root's path at key_index 0..SHARE_KEY_INDEXES-1
 * (`vault_shares.path_hash` is per path, and a path names its key_index): the SDK uses key_index 0. A share at a higher
 * index ends at its absolute limit, as one a direct contract caller leaves (D233).
 */
export const SHARE_KEY_INDEXES = 64;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isSalt = (v: unknown): v is number[] => Array.isArray(v) && v.length >= 16 && v.length <= 64 && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);
export const isEpoch = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
export const isMemberKey = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);
const onlyKeys = (o: Record<string, unknown>, keys: string[]): boolean => Object.keys(o).length === keys.length && keys.every((k) => k in o);

type LinkBody = { kind: 'link'; accountJwt: string; newJwt: string; epoch: number; salt: number[]; noGoogleHere: boolean } | { kind: 'cancel' | 'unlink'; jwt: string; memberKey: string; epoch: number; salt: number[] };

/**
 * The body, exactly its fields. `passkeys` (the env takes a passkey proof on these routes: `PASSKEYS` on and a v7
 * contract) lets the acting side, `accountJwt` or `jwt`, be a passkey proof's text; without it the answers are the
 * ones from before passkeys, word for word. `/v1/link` may also carry `noGoogleHere: true` when it adds an email sign-in,
 * as `/v1/login` does (its person answered "No" to "Used Google here before?"): for the check only, never relayed.
 */
export function toLinkBody(endpoint: LinkEndpoint, body: unknown, passkeys = false): LinkBody | { error: string } {
  if (!isObj(body)) return { error: 'Body must be a JSON object' };
  const acting = (v: unknown): v is string => isToken(v) || (passkeys && isPasskeyProofShape(v));
  if (endpoint === LINK_ENDPOINT) {
    const { noGoogleHere, ...required } = body;
    if (!onlyKeys(required, ['accountJwt', 'newJwt', 'epoch', 'salt'])) return { error: 'Body must be {"accountJwt", "newJwt", "epoch", "salt"}' };
    const { accountJwt, newJwt, epoch, salt } = body;
    if (!acting(accountJwt) || !isToken(newJwt)) return { error: passkeys ? 'accountJwt must be an ID token or a passkey proof, and newJwt an ID token' : 'accountJwt and newJwt must be ID tokens' };
    if (!isEpoch(epoch)) return { error: 'epoch must be a u64' };
    if (!isSalt(salt)) return { error: 'salt must be 16 to 64 bytes' };
    if (noGoogleHere !== undefined && !(noGoogleHere === true && isJsonForm(newJwt))) return { error: 'noGoogleHere is true, with an email token as newJwt only' };
    return { kind: 'link', accountJwt, newJwt, epoch, salt, noGoogleHere: noGoogleHere === true };
  }
  if (!onlyKeys(body, ['jwt', 'memberKey', 'epoch', 'salt'])) return { error: 'Body must be {"jwt", "memberKey", "epoch", "salt"}' };
  const { jwt, memberKey, epoch, salt } = body;
  if (!acting(jwt)) return { error: passkeys ? 'jwt must be an ID token or a passkey proof' : 'jwt must be an ID token' };
  if (!isMemberKey(memberKey)) return { error: 'memberKey must be an identity key (64 lowercase hex characters)' };
  if (!isEpoch(epoch)) return { error: 'epoch must be a u64' };
  if (!isSalt(salt)) return { error: 'salt must be 16 to 64 bytes' };
  return { kind: endpoint === LINK_CANCEL_ENDPOINT ? 'cancel' : 'unlink', jwt, memberKey, epoch, salt };
}

const refused = (reason: string, error: string): LinkRefusal => ({ status: 422, code: 'link_refused', reason, error });
const unavailable: LinkRefusal = { status: 502, code: 'near_unavailable', error: 'Could not read the sign-in methods on chain' };
/** retire.rs `assert_not_removed`: the acting sign-in is a root whose removal is in force (only a passkey can be). */
const removedActor: LinkRefusal = { status: 409, code: 'sign_in_removed', error: 'This sign-in was removed from its wallet' };
const isRemoved = (who: Who): boolean => who.identity.status === 'own' && who.account?.retirement?.inForce === true;
/** D1065: an add into an account whose root's removal waits (only a passkey root can have one). */
const removalWaiting: LinkRefusal = { status: 409, code: 'removal_waiting', error: 'This wallet’s passkey is being removed; no sign-in can be added until that is settled' };

interface Who {
  token: LoginToken;
  identity: IdentityView;
  account: AccountView | null;
}

/** Reads `token`'s identity and account; null (502) when the chain can't be read or answers another key than ours. */
async function read(env: Env, scopeId: string, token: LoginToken): Promise<Who | null> {
  const [identity, account] = await Promise.all([getIdentity(env, scopeId, token.provider, token.sub), getAccount(env, scopeId, token.provider, token.sub)]);
  if (!(await checkKey(scopeId, { provider: token.provider, sub: token.sub, identity, account }))) return null;
  return { token, identity, account };
}

/** The identity opens a wallet: its own, or as an active member of an account. */
const reachesWallet = (i: IdentityView): boolean => i.status === 'member' || (i.status === 'own' && i.opened);

/**
 * Why the account's side may not take another sign-in while the check decides: it has no wallet (`wallet_not_open`), or
 * NEAR gives no certain answer (`near_unavailable`). Read at the final block, on the first two providers, each on its
 * own, and they must agree. Null when it has one.
 */
async function accountNotOpen(env: Env, scopeId: string, a: { provider: string; sub: string }): Promise<LinkRefusal | null> {
  const args = { scope_id: scopeId, provider: a.provider, sub: a.sub };
  try {
    const key = hex(await identityKey(scopeId, a.provider, a.sub));
    const [one, two] = await Promise.all(
      rpcEndpoints(env)
        .slice(0, 2)
        .map(async (url) => {
          const view = parseIdentity(await nearRpcEndpoint(url, { health: new RpcHealth(), viewTimeoutMs: VIEW_TIMEOUT_MS }).view<unknown>(env.SIGNER_ACCOUNT, 'get_identity', args, 'final'));
          if (view.key !== key) throw new Error('get_identity: another identity');
          return reachesWallet(view);
        }),
    );
    return noWalletYet({ confirmed: one !== undefined && (two === undefined || two === one), opened: one === true });
  } catch {
    return noWalletYet({ confirmed: false });
  }
}

/** link_identity's rules in the contract's order (links.rs), from the chain now. Also returns the account root, and whether the account's side opens a wallet. */
async function precheckLink(env: Env, scopeId: string, a: LoginToken, n: LoginToken, epoch: number, salt: Uint8Array): Promise<LinkRefusal | { root: { provider: string; sub: string }; hasWallet: boolean }> {
  const config = await getConfig(env);
  if (!config.links_open) return { status: 409, code: 'links_unavailable', error: 'Links wait until the owner accepts the wallets opened before v3' };
  const [who, added] = await Promise.all([read(env, scopeId, a), read(env, scopeId, n)]);
  if (!who || !added) return unavailable;
  const rootRef = who.identity.root ?? { provider: a.provider, sub: a.sub };
  const rootIk = who.identity.status === 'own' ? fromHex(who.identity.key) : await identityKey(scopeId, rootRef.provider, rootRef.sub);
  const [newNonce, accountNonce] = await Promise.all([
    linkNewNonce(env.SIGNER_ACCOUNT, scopeId, rootIk, n.provider, epoch, salt),
    linkAccountNonce(env.SIGNER_ACCOUNT, scopeId, rootIk, fromHex(added.identity.key), epoch, salt),
  ]);
  if (n.nonce !== newNonce || a.nonce !== accountNonce) return refused('link_mismatch', 'Link nonce doesn’t match');
  if (who.identity.key === added.identity.key) return refused('same_identity', 'Identities must differ');
  if (isRemoved(who)) return removedActor;
  // Passkey linking piece 4 (D1065): no add while the account's root (a passkey) waits to be removed. A copied
  // passkey whose removal the owner asked for must not plant a backup that outlasts it (24 h against the removal's
  // 7 days). The contract still takes it from a direct call; this keeps Journear's relay out of it.
  if (who.account?.retirement && !who.account.retirement.inForce) return removalWaiting;
  // D1059 answer 4: in a wallet made with a passkey only the passkey proves an add; a backup never adds another
  // (the contract would take any active sign-in, so a stolen backup could plant a second way in).
  if (who.identity.status !== 'own' && who.account?.root.provider === 'passkey') return refused('passkey_required', 'Only the wallet’s passkey can add a sign-in');
  if (who.identity.status === 'pending') return { status: 409, code: 'link_pending', error: 'Sign-in method link is pending' };
  if (added.identity.opened) return refused('has_wallet', 'Sign-in method already has a wallet');
  if (added.identity.status !== 'own' || (added.account !== null && added.account.members.length > 0)) return refused('already_linked', 'Sign-in method is already linked');
  const room = roomFor(who.account, who.account?.root.provider ?? a.provider, n.provider);
  if (room) return room;
  if (epoch !== (who.account?.epoch ?? 0)) return refused('stale_epoch', 'Wrong epoch');
  return { root: who.account?.root ?? rootRef, hasWallet: reachesWallet(who.identity) };
}

/**
 * cancel_link's and unlink_identity's rules (links.rs), from the account the acting identity is in. `activeActor`
 * (Passport Home's cancel, D902) is stricter than the contract: the acting identity is never the pending member itself
 * and never pending, so only a sign-in that already opens the wallet cancels another one's link.
 */
export async function precheckChange(
  env: Env,
  scopeId: string,
  action: 'cancel' | 'unlink',
  j: LoginToken,
  memberKey: string,
  epoch: number,
  salt: Uint8Array,
  opts: { activeActor?: boolean } = {},
): Promise<LinkRefusal | { root: { provider: string; sub: string } }> {
  const who = await read(env, scopeId, j);
  if (!who) return unavailable;
  const account = who.account;
  // The member must be in the acting identity's account: anything else fails on chain (no such member, or a nonce
  // over another root), so it is refused here.
  if (!account) return refused('no_such_member', 'No such member');
  const root = await accountRootIk(scopeId, account);
  const member = account.members.find((m) => m.key === memberKey);
  if (!member && !(action === 'unlink' && memberKey === root)) return refused('no_such_member', 'No such member');
  const expected = await linkChangeNonce(env.SIGNER_ACCOUNT, scopeId, action, fromHex(root), fromHex(memberKey), epoch, salt);
  if (j.nonce !== expected) return refused('link_mismatch', 'Link nonce doesn’t match');
  const self = who.identity.key;
  if (action === 'cancel') {
    // Home's rule (D902): never the waiting sign-in itself. A pending actor cancelling another member is then refused
    // by the contract's own rule just below, as for the window.
    if (opts.activeActor && self === memberKey) return refused('not_allowed', 'Passport Home cancels another sign-in’s link only');
    if (self !== memberKey) {
      if (who.identity.status === 'pending') return { status: 409, code: 'link_pending', error: 'Sign-in method link is pending' };
    }
    if (isRemoved(who)) return removedActor;
    if (epoch !== account.epoch) return refused('stale_epoch', 'Wrong epoch');
    if (!member || member.active) return refused('no_such_member', 'No such member');
  } else {
    if (isRemoved(who)) return removedActor;
    // The root's power is the root's, or, once its removal is in force, the oldest active member's (retire.rs
    // `acting_root`).
    if (self !== actingRoot(account, root) && self !== memberKey) return refused('not_allowed', 'Only the root or the member itself can unlink');
    if (epoch !== account.epoch) return refused('stale_epoch', 'Wrong epoch');
    if (memberKey === root) return refused('cannot_unlink_root', 'Cannot unlink the root');
    if (!member?.active) return refused('no_such_member', 'No such member');
    // retire.rs `after_member_left`: under a removal in force the member leaving must not be the wallet's last way in.
    // (While a removal only waits, unlinking the last active backup voids the removal instead: allowed.)
    if (account.retirement?.inForce && !account.members.some((m) => m.key !== memberKey && m.active)) return refused('last_sign_in', 'A wallet must keep one sign-in');
  }
  return { root: account.root };
}

/**
 * Who holds the root's power over `account` (retire.rs `acting_root`): the root (`rootIk`), or, once its removal is in
 * force, the active member with the lowest `effectiveAtMs`, the lower identity key breaking a tie (lowercase hex of
 * equal length orders as its bytes do). `members[].active` and `effectiveAtMs` are the contract's own view
 * (`member_active`; an active member's own time). With no active member, the root, as the contract falls back.
 */
export function actingRoot(account: AccountView, rootIk: string): string {
  if (!account.retirement?.inForce) return rootIk;
  let holder: AccountView['members'][number] | null = null;
  for (const m of account.members) {
    if (!m.active) continue;
    if (!holder || m.effectiveAtMs < holder.effectiveAtMs || (m.effectiveAtMs === holder.effectiveAtMs && m.key < holder.key)) holder = m;
  }
  return holder?.key ?? rootIk;
}

/**
 * Revokes every live vault share of `root`'s path in `scopeId`, in every app of the scope (key_index
 * 0..SHARE_KEY_INDEXES-1). Logged with its count only; a failure is logged and never fails the answer (the link
 * change is already on chain, and the shares end at their own limits). True when the revocation was written (D902:
 * Home says devices will be asked to sign in again only then).
 *
 * With `openedBefore` (D1162, the cron's removal cut-off, removal-cutoff.ts) only the shares the contract cuts off at
 * that moment end: a session opened before it (`vault_shares.session_opened_at`, the chain's clock), or with no
 * recorded open time one made before it plus the longest session (the safe rule, vault/floor-sql.ts `cutOffSql`). A
 * backup's sign-in after the removal took force keeps its share. Without it, every live share of the path, as before.
 */
export async function revokeAccountShares(
  env: Env,
  scopeId: string,
  root: { provider: string; sub: string },
  ctx: { requestId: string; endpoint: string; appId?: string },
  now = Date.now(),
  openedBefore?: number,
): Promise<boolean> {
  try {
    const hashes = await Promise.all(Array.from({ length: SHARE_KEY_INDEXES }, (_, k) => sha256(new TextEncoder().encode(`${scopeId}#${root.provider}#${root.sub}#${k}`))));
    const marks = hashes.map((_, i) => `?${i + 3}`).join(', ');
    const bound = `?${hashes.length + 3}`;
    const cut = openedBefore === undefined ? '' : ` AND ${cutOffSql('session_opened_at', 'created_at', bound)}`;
    const res = await env.DB.prepare(
      `UPDATE vault_shares SET revoked_at = ?1, ${BLANK_SHARE}
        WHERE revoked_at IS NULL AND app_id IN (SELECT id FROM apps WHERE scope_id = ?2) AND path_hash IN (${marks})${cut}
        RETURNING 1 AS ended`,
    )
      .bind(now, scopeId, ...hashes, ...(openedBefore === undefined ? [] : [openedBefore]))
      .all();
    // The shares ended are the statement's own rows (RETURNING, never `meta.changes`: vault/shares.ts `markRevoked`).
    log({ event: 'link_shares_revoked', requestId: ctx.requestId, appId: ctx.appId, endpoint: ctx.endpoint, removed: res.results.length });
    return true;
  } catch {
    log({ event: 'link_shares_revoke_failed', requestId: ctx.requestId, appId: ctx.appId, endpoint: ctx.endpoint, code: 'internal' }, 'error');
    return false;
  }
}

const pair = (minute: number, day: number): Limit[] => [
  { name: 'minute', windowMs: MINUTE, max: minute },
  { name: 'day', windowMs: DAY, max: day },
];

/**
 * The account's own window (`link-root:<scope>:<root ik>`): adds, or changes (cancels and unlinks). Passport Home's cancel
 * (home/link-cancel.ts, D902) counts in the same changes window, so an account's 100 a day are shared by every route.
 */
export function linkRootWindow(scopeId: string, rootIk: string, add: boolean): OwnerActionWindow {
  return {
    subject: `link-root:${scopeId}:${rootIk}`,
    label: add ? 'links per account' : 'link changes per account',
    limits: add ? pair(LINK_ADDS_PER_ROOT_MINUTE, LINK_ADDS_PER_ROOT_DAY).map((l) => ({ ...l, name: `add:${l.name}` })) : pair(LINK_CHANGES_PER_ROOT_MINUTE, LINK_CHANGES_PER_ROOT_DAY).map((l) => ({ ...l, name: `change:${l.name}` })),
  };
}

/** What an add takes from everybody: the app's adds, and all apps' together. */
const sharedAddWindows = (app: App): OwnerActionWindow[] => [
  { subject: `app:${app.id}:link-adds`, label: 'app links', limits: pair(LINK_ADDS_PER_APP_MINUTE, LINK_ADDS_PER_APP_DAY) },
  { subject: 'link-global', label: 'links', limits: [{ name: 'day', windowMs: DAY, max: LINK_ADDS_GLOBAL_DAY }] },
];

/**
 * The link limits (see the constants), asked once every check has passed, narrowest first; a refusal takes the earlier
 * windows' hits back (handlers.ts `hitAll`). Null when the request may be relayed.
 */
async function linkLimits(env: Env, ctx: Ctx, app: App, add: boolean, rootIk: string, now: number): Promise<Response | null> {
  const root = linkRootWindow(app.scope_id, rootIk, add);
  const windows: OwnerActionWindow[] = add ? [root, ...sharedAddWindows(app)] : [root];
  try {
    const refused = await hitAll(env, windows, ctx.requestId, undefined, now);
    if (refused) return reject(ctx, 429, 'rate_limited', `Rate limit exceeded (${refused.window.label} per ${refused.limit.replace(/^(add|change):/u, '')})`, { 'retry-after': String(refused.retryAfterS) });
  } catch {
    return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
  }
  if (!add) {
    // The app-wide removal windows only alarm (review M2): a cancel or unlink is never refused for others' traffic.
    try {
      const hit = await limiter(env, `app:${app.id}:link-changes`).hit(pair(LINK_CHANGES_PER_APP_MINUTE, LINK_CHANGES_PER_APP_DAY));
      if (!hit.ok) log({ event: 'link_changes_high', requestId: ctx.requestId, appId: app.id, endpoint: ctx.endpoint, code: hit.limit }, 'warn');
    } catch {
      // Counting only: a limiter failure never refuses a removal.
    }
  }
  return null;
}

/** An add the wallet check refused gives back the places it took from everybody; the account's own stay taken. */
async function unhitShared(env: Env, ctx: Ctx, app: App, at: number): Promise<void> {
  const back = await Promise.all(sharedAddWindows(app).map((w) => settle(limiter(env, w.subject).unhit(w.limits, at))));
  if (back.some((b) => !b.ok)) log({ event: 'rate_limit_unhit_failed', requestId: ctx.requestId, appId: app.id, endpoint: ctx.endpoint }, 'warn');
}

export async function handleLinkEndpoint(request: Request, env: Env, endpoint: LinkEndpoint, requestId: string, exec?: ExecutionContext): Promise<Response> {
  const ctx = newCtx(env, requestId, endpoint, request);
  try {
    return await linkEndpoint(request, env, endpoint, ctx, exec);
  } catch (err) {
    finishUsageOnThrow(ctx);
    throw err;
  }
}

/** Whether the body's acting side (`/v1/link`'s `accountJwt`, the others' `jwt`) is a passkey proof's text, by its prefix only. */
const actingIsPasskey = (add: boolean, body: unknown): boolean => {
  if (!isObj(body)) return false;
  const acting = add ? body.accountJwt : body.jwt;
  return typeof acting === 'string' && isPasskeyProofText(acting);
};

async function linkEndpoint(request: Request, env: Env, endpoint: LinkEndpoint, ctx: Ctx, exec?: ExecutionContext): Promise<Response> {
  const { requestId } = ctx;
  const now = Date.now();
  const add = endpoint === LINK_ENDPOINT;
  const gate = await appGate(request, env, ctx, add ? 'link' : 'link-change');
  if (!gate.ok) return gate.response;
  const { app } = gate;
  // Past the gate: every outcome from here on is one usage event (usage/event.ts), so a link's relayed gas reaches the
  // ledger like a login's (review H1).
  beginUsage(ctx, { orgId: app.org_id, appId: app.id, scopeId: app.scope_id, exec });
  const parsed = await readJson(request, MAX_BODY);
  if (!parsed.ok) return reject(ctx, parsed.status, 'bad_request', parsed.error);
  // A passkey proof is read as one only where the env takes it (the switch on, a v7 contract). The switch is asked
  // first, and the chain only for a body that carries a proof: every other request reads nothing more than before.
  let passkeys = false;
  if (passkeysOn(env) && actingIsPasskey(add, parsed.body)) {
    try {
      passkeys = await passkeyLinksOn(env);
    } catch {
      return reject(ctx, 502, 'near_unavailable', 'Could not read the contract config');
    }
  }
  const body = toLinkBody(endpoint, parsed.body, passkeys);
  if ('error' in body) return reject(ctx, 400, 'bad_request', body.error);
  const acting = body.kind === 'link' ? body.accountJwt : body.jwt;
  const passkeyActs = passkeys && isPasskeyProofText(acting);

  // A passkey proof's brakes, before anything is read for it (as a passkey sign-in, login.ts): for an add, the app's
  // own choice and its stop; for every route, this address's block.
  if (passkeyActs) {
    if (add) {
      try {
        if (!(await appLoginMethods(env.DB, app.id)).includes('passkey')) return reject(ctx, 403, 'login_method_disabled', 'Passkey sign-in is not turned on for this app');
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
  }

  // Every token genuine, unexpired and a client of the app's scope; a passkey proof verified for this scope, its nonce
  // compared in the precheck below.
  const jwts = body.kind === 'link' ? [body.accountJwt, body.newJwt] : [body.jwt];
  const tokens: LoginToken[] = [];
  let passkey: VerifiedPasskeyProof | null = null;
  let pairWasInForce = false;
  for (const jwt of jwts) {
    if (passkeyActs && jwt === acting) {
      const proved = await verifyPasskeyLogin(env, jwt, now, { scopeId: app.scope_id, nonce: null });
      if (!proved.ok) return loginTokenRefusal(ctx, proved);
      // Only an ordinary proof: a registering one sets a passkey up and is never an account proof.
      if (proved.proof.form !== 'ordinary') return done(ctx, 422, { error: 'A registering proof is not accepted here', code: 'link_refused', reason: 'registering_proof' });
      passkey = proved.proof;
      pairWasInForce = proved.pairInForce;
      tokens.push(proved.token);
      continue;
    }
    // A removal takes an email token whatever the app's login_methods say (review L6).
    const v = await verifyLoginToken(env, jwt, now, { app, exec, anyLoginMethod: !add });
    if (!v.ok) return loginTokenRefusal(ctx, v);
    if (v.token.nonce === null) return reject(ctx, 400, 'nonce_mismatch', 'The ID token has no nonce');
    tokens.push(v.token);
  }
  const checks = await Promise.all([
    ...tokens.map((t) => settle(checkClientScope(env, t.provider, t.aud, app.scope_id, now, exec))),
    ...tokens.map((t) => chainGate(env, t.kid === null ? null : { provider: t.provider, kid: t.kid }, requestId).then((g) => ({ ok: true as const, value: g }))),
  ]);
  for (const c of checks.slice(0, tokens.length)) {
    if (!c.ok) return reject(ctx, 502, 'near_unavailable', 'Could not read the app registry');
    if (c.value) return reject(ctx, c.value.status, c.value.code, c.value.error);
  }
  for (const c of checks.slice(tokens.length)) {
    if (c.ok && c.value && 'retryAfterS' in c.value) return chainGateResponse(ctx, c.value);
  }

  // The contract's own rules, from the chain now.
  const salt = Uint8Array.from(body.salt);
  // The switch of the check before a new wallet, read beside them for an add; and while it is on, whether the account's
  // side has a wallet at all.
  const switchRead = body.kind === 'link' ? settle(readSwitch(env, app.scope_id)) : null;
  const notOpenRead = switchRead?.then((s) => (s.ok && s.value.state === 'on' ? accountNotOpen(env, app.scope_id, tokens[0]!) : null));
  let checked: LinkRefusal | { root: { provider: string; sub: string }; hasWallet?: boolean };
  try {
    checked =
      body.kind === 'link'
        ? await precheckLink(env, app.scope_id, tokens[0]!, tokens[1]!, body.epoch, salt)
        : await precheckChange(env, app.scope_id, body.kind, tokens[0]!, body.memberKey, body.epoch, salt);
  } catch {
    checked = unavailable;
  }
  if ('status' in checked) return done(ctx, checked.status, { error: checked.error, code: checked.code, ...(checked.reason ? { reason: checked.reason } : {}) });
  const notOpen = await notOpenRead;
  if (notOpen) return reject(ctx, notOpen.status, notOpen.code, notOpen.error);
  lap(ctx, 'checks');

  const call =
    body.kind === 'link'
      ? { method: 'link_identity', args: { scope_id: app.scope_id, account_jwt: body.accountJwt, new_jwt: body.newJwt, epoch: body.epoch, salt: body.salt } }
      : { method: body.kind === 'cancel' ? 'cancel_link' : 'unlink_identity', args: { scope_id: app.scope_id, jwt: body.jwt, member_key: body.memberKey, epoch: body.epoch, salt: body.salt } };
  // The same request already panicked for a link state in this isolate (panic-cache.ts): answered from here. A
  // passkey proof stands in the key by its verified content (passkey/verify.ts `passkeyRequestKey`), not its text.
  const keyed = passkey ? { ...call.args, [body.kind === 'link' ? 'account_jwt' : 'jwt']: await passkeyRequestKey(call.method, app.scope_id, passkey) } : call.args;
  const panicKey = await requestKey(call.method, keyed);
  const recalled = recalledPanic(panicKey);
  if (recalled) return done(ctx, recalled.status, { error: recalled.error, code: recalled.code });
  // One relay per set of tokens across isolates (review M1): a parallel or later duplicate can only fail on chain (a
  // nonce commits to the epoch, which the first one moves), so it is refused here. Released when the relay certainly
  // didn't execute; kept otherwise, until the tokens expire.
  const claim = await requestKey('link-tokens', { tokens: jwts });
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
  const rootIk = hex(await identityKey(app.scope_id, checked.root.provider, checked.root.sub));
  let attempt: NewWalletAttempt | null = null;
  let result: RelayResult;
  try {
    // An add asks whether this would be the person's second wallet beside its own limits, both waited for whichever says
    // no first, and nothing is sent unless both said yes. The account's side is marked too when it has no wallet yet: only
    // possible while the check doesn't decide, and once it does, that account must not look as if nobody had used it.
    if (body.kind === 'link' && switchRead) {
      attempt = new NewWalletAttempt(env, exec, { requestId, endpoint: ctx.endpoint, appId: app.id, scopeId: app.scope_id }, switchRead, {
        signIns: [tokens[1]!, ...(checked.hasWallet ? [] : [tokens[0]!])].map(signInToMark).filter((x) => x !== null),
        joins: checked.root,
        unread: false,
        noGoogleHere: body.noGoogleHere,
        matchFirst: Promise.resolve(false),
        linkWaits: true,
        adds: true,
      });
    }
    const hitAt = Date.now();
    const limitsRead = settle(linkLimits(env, ctx, app, add, rootIk, hitAt));
    const verdict = attempt ? await timed(ctx, 'walletCheck', attempt.verdict) : null;
    if (verdict) ctx.walletCheck = verdict.open ? verdict.how : verdict.reason;
    const limits = await limitsRead;
    if (!limits.ok) throw limits.error;
    if (limits.value) {
      await unclaim();
      return limits.value;
    }
    if (verdict && !verdict.open) {
      // The person may answer a question, or fetch the address, and send the same tokens again.
      await Promise.all([unclaim(), unhitShared(env, ctx, app, hitAt)]);
      const no = newWalletRefusal(verdict);
      return done(ctx, no.status, no.body, no.headers);
    }

    // A passkey proof's relay takes an open-relay slot for this address and a pool (the existing brake), given back
    // unless the contract refuses a proof this API verified. An add: the app's pool, as a sign-in. A cancel or unlink:
    // the wallet's own pool, which no other wallet's relays fill.
    let slot: Extract<RelaySlot, { ok: true }> | null = null;
    if (passkey) {
      let taken: RelaySlot;
      try {
        taken = await reservePasskeyRelay(env, request, add ? app : { id: `link-change:${app.scope_id}:${rootIk}` }, requestId);
      } catch {
        await unclaim();
        return reject(ctx, 503, 'rate_limiter_unavailable', 'Try again');
      }
      if (!taken.ok) {
        await unclaim();
        const error = taken.limit === 'ip' ? 'Too many passkey sign-ins from this network at once, try again shortly' : 'Too many passkey sign-ins for this app at once, try again shortly';
        return done(ctx, 429, { error, code: 'rate_limited', reason: 'passkey_busy' }, { 'retry-after': '5' });
      }
      slot = taken;
    }

    // The attempt hears the relay's own end, whatever becomes of this request.
    const sent = (relayed: Promise<PoolRelayResult>): Promise<PoolRelayResult> => {
      attempt?.sent(relayed, (r) => r.ok);
      return relayed;
    };
    result = slot && passkey ? await relayOnPasskey(env, request, exec, { requestId, endpoint: ctx.endpoint }, call, { slot, proof: passkey, pairWasInForce, app, sent }) : await sent(relay(env, 'session', call, requestId));
  } finally {
    // Whatever ended this request before its relay, a throw included: nothing was sent, so the mark is taken back.
    attempt?.abandon();
    await attempt?.settled();
  }
  lapRelay(ctx, result);
  if (!result.ok && NOT_EXECUTED.has(result.code)) await unclaim();
  if (!result.ok) return relayFailure(ctx, env, result, panicKey);
  await revokeAccountShares(env, app.scope_id, checked.root, ctx);
  await countLinkUsage(env, app.id, result.linkTally, ctx, exec);
  // The wallet directory's identities (D314): the account as the chain has it now, with the subs these tokens carried.
  // A passkey's proof lends no `sub` here (as retire.ts); the account's root row is written from the chain's own answer,
  // a passkey root's with its `sub` (D1047).
  const known = tokens.filter((t) => t.provider !== PASSKEY_PROVIDER).map((t) => ({ provider: t.provider, sub: t.sub }));
  const hint = body.kind === 'link' ? undefined : { memberKey: body.memberKey, action: body.kind };
  await inBackground(exec, () => syncAccount(env, app.scope_id, checked.root, known, { requestId, endpoint: ctx.endpoint, appId: app.id }, hint ? { hint } : {}));
  if (body.kind === 'link') {
    await countEmailUsage(env, app.id, 'links', ctx, exec);
    const at = result.result;
    if (!Number.isSafeInteger(at)) return done(ctx, 502, { error: 'The contract returned no activation time', code: 'bad_contract_result', nearTx: result.nearTx });
    return done(ctx, 200, { result: { effectiveAtMs: at }, nearTx: result.nearTx });
  }
  return done(ctx, 200, { result: null, nearTx: result.nearTx });
}

/** Tests only: the path hashes revokeAccountShares covers, hex. */
export async function accountShareHashes(scopeId: string, root: { provider: string; sub: string }): Promise<string[]> {
  return Promise.all(Array.from({ length: SHARE_KEY_INDEXES }, async (_, k) => hex(await sha256(new TextEncoder().encode(`${scopeId}#${root.provider}#${root.sub}#${k}`)))));
}
