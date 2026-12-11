// Whose rows a Hana Home identity may see and stop in a scope (docs/hana-home-spec.md "Home: list and revoke"): the
// account root its partner logins derive, so a linked member reaches its root's shares, consents and email consents.
//
// The root comes from the wallet directory (D466), by the same rule `GET /v1/home/apps` uses for "mine": only a row the
// directory records as `active` for this `(provider, sub)` counts, and its account's root row gives the root. With no such
// row (an unlinked user Hana never recorded, a purged scope, a link still in its delay), the identity's own path is used:
// it finds an unlinked user's rows and no one else's. Every list and every revoke takes the root from here, so whatever
// the list shows can be stopped and nothing else can.
//
// The path is `{scope}#{provider}#{sub}#0`: key index 0 is the only one the vault opens (vault/login.ts `KEY_INDEX`), so it
// is the only path a share or a consent is ever recorded under. Its sha256 is what `vault_shares.path_hash` and
// `vault_consents.path_hash` hold. Nothing here derives a key or changes a path.
//
// A root that isn't the identity itself (a member's account) is the directory's word, which can be stale: an unlink whose
// background sync failed leaves the removed login `active` there. So before anything personal is shown (shared addresses)
// or anything is stopped, that root is confirmed on chain (`confirmMember`, one uncached `get_identity` view; a view works
// through a governance pause). Read failures fail closed (D661).
//
// A PASSKEY (P5-c, D1032; security review of PR 349). A passkey whose removal is in force keeps its record, and its own
// path is still its wallet's path, so its own root is never taken on the directory's silence: before any root of a
// passkey identity is used (`scopeRoot`), the chain must say, on two RPC providers that agree, that the passkey's
// removal in that scope is not in force (`assertSignInKept`): `SignInRemoved` when it is, `SignInUnread` when the chain
// can't say (fail closed). A removal that is only waiting changes nothing, as on chain (retire.rs `assert_not_removed`
// refuses only one in force), except that one whose time has come by the Worker's clock counts as in force: the chain's
// next block says so too, unless the removal lapses for want of an active backup. A passkey's own row is never
// read here (D972 choice 18), so `overlayRoots` lists nothing for it: a list that needs no scope shows a passkey nothing
// to act on. The directory does hold a passkey wallet's rows (D1047, the Tech Lead's decision): the vault's wallet
// record writes the user, the wallets and the passkey as the root row (its `sub`) after any sign-in on the path, and a
// backup's sign-in writes the backup's row. So a Google or email BACKUP is found as any member (`member: true`, root
// provider `passkey`), confirmed on chain before anything is shown or stopped, like every member.
//
// SECURITY: `(provider, sub)` comes only from `homeGate`'s verified token. Nothing here logs a `sub`, a root, a path or a
// path hash.
import { identitySub } from '@hana-id/core/identity';
import { PASSKEY_PROVIDER } from '@hana-id/core/passkey';
import { sha256 } from '../bytes.ts';
import type { Env } from '../env.ts';
import { type Ctx, reject } from '../handlers.ts';
import { identitySubKey } from '../identity/signer.ts';
import { type IdentityView, getIdentity, parseIdentity } from '../link-views.ts';
import { RpcHealth, VIEW_TIMEOUT_MS, nearRpcEndpoint, rpcEndpoints } from '../near/rpc.ts';
import type { HomeIdentity } from './identity.ts';

/** The only key index a vault opens, so the only one shares and consents are recorded under. */
export const HOME_KEY_INDEX = 0;

export interface HomeRoot {
  scopeId: string;
  /** The account root the identity's partner logins derive in this scope: its own when the directory records no account. */
  root: { provider: string; sub: string };
  /** sha256(utf8(path)) of the root's path at key index 0. */
  pathHash: Uint8Array;
  /** The account's User ID in the scope (`email_consents.user_sub`), or null when the env has no IDENTITY_SUB_KEY. */
  userSub: string | null;
  /** The root is another identity's (the directory says this one is a member of its account): confirm it before acting. */
  member: boolean;
}

interface RootRow {
  scope_id: string;
  root_provider: string;
  root_sub: string;
  token_sub: string;
}

/** The identity's `active` directory rows joined to their account's root. */
const ROOTS = `SELECT i.scope_id, r.provider AS root_provider, r.sub AS root_sub, u.token_sub
  FROM end_user_identities i
  JOIN end_user_identities r ON r.scope_id = i.scope_id AND r.user_id = i.user_id AND r.role = 'root' AND r.status = 'active' AND r.sub IS NOT NULL
  JOIN end_users u ON u.user_id = i.user_id
 WHERE i.sub = ?1 AND i.provider = ?2 AND i.status = 'active'`;

export const rootPathHash = async (scopeId: string, root: { provider: string; sub: string }): Promise<Uint8Array> =>
  sha256(new TextEncoder().encode(`${scopeId}#${root.provider}#${root.sub}#${HOME_KEY_INDEX}`));

const toRoot = async (r: RootRow, who: Pick<HomeIdentity, 'provider' | 'sub'>): Promise<HomeRoot> => {
  const root = { provider: r.root_provider, sub: r.root_sub };
  return { scopeId: r.scope_id, root, pathHash: await rootPathHash(r.scope_id, root), userSub: r.token_sub, member: root.provider !== who.provider || root.sub !== who.sub };
};

/**
 * The scopes where the directory records this identity, in scope order after `after`, at most `limit + 1` (so the caller
 * can tell whether there is a next page). Throws when D1 can't answer.
 */
export async function overlayRoots(db: D1Database, identity: Pick<HomeIdentity, 'provider' | 'sub'>, after: string | null, limit: number): Promise<HomeRoot[]> {
  // A passkey wallet's root row (written by the vault's wallet record and a backup's sign-in, D1047) is never read
  // for the passkey itself (D972 choice 18): nothing here asks the chain. Its backup is listed as any member.
  if (identity.provider === PASSKEY_PROVIDER) return [];
  const { results } = await db
    .prepare(`${ROOTS} AND i.scope_id > ?3 ORDER BY i.scope_id LIMIT ?4`)
    .bind(identity.sub, identity.provider, after ?? '', limit + 1)
    .all<RootRow>();
  const out: HomeRoot[] = [];
  for (const r of results) if (!out.some((x) => x.scopeId === r.scope_id)) out.push(await toRoot(r, identity));
  return out;
}

/**
 * One scope's root for this identity: the directory's account root, else the identity's own. Throws when D1 can't
 * answer. For a passkey, first `assertSignInKept` (throws `SignInRemoved`, `SignInUnread`), and its directory row is never read.
 */
export async function scopeRoot(env: Env, scopeId: string, identity: Pick<HomeIdentity, 'provider' | 'sub'>, now: number = Date.now()): Promise<HomeRoot> {
  if (identity.provider === PASSKEY_PROVIDER) {
    await assertSignInKept(env, scopeId, identity, now);
    return ownRoot(env, scopeId, identity);
  }
  const row = await env.DB.prepare(`${ROOTS} AND i.scope_id = ?3 LIMIT 1`).bind(identity.sub, identity.provider, scopeId).first<RootRow>();
  if (row) return toRoot(row, identity);
  return ownRoot(env, scopeId, identity);
}

/** The identity's own root in the scope: its own path, its own User ID. */
export async function ownRoot(env: Pick<Env, 'IDENTITY_SUB_KEY'>, scopeId: string, identity: Pick<HomeIdentity, 'provider' | 'sub'>): Promise<HomeRoot> {
  const root = { provider: identity.provider, sub: identity.sub };
  const key = identitySubKey(env);
  return { scopeId, root, pathHash: await rootPathHash(scopeId, root), userSub: typeof key === 'string' ? null : identitySub(key, scopeId, root), member: false };
}

/**
 * Whether the chain agrees that the identity is a member of `r`'s root now (`get_identity`: status `member`, that root).
 * One view call, never cached. Throws when the chain can't answer: the caller fails closed.
 */
export async function confirmMember(env: Env, r: HomeRoot, identity: Pick<HomeIdentity, 'provider' | 'sub'>): Promise<boolean> {
  const view = await getIdentity(env, r.scopeId, identity.provider, identity.sub);
  return view.status === 'member' && view.root !== null && view.root.provider === r.root.provider && view.root.sub === r.root.sub;
}

/**
 * The root a stop may act for: an own root as it is; a member's only once the chain confirms it, and the identity's own
 * when the chain says the directory is stale. Throws when the chain can't answer.
 */
export async function confirmedRoot(env: Env, r: HomeRoot, identity: Pick<HomeIdentity, 'provider' | 'sub'>): Promise<HomeRoot> {
  if (!r.member) return r;
  return (await confirmMember(env, r, identity)) ? r : ownRoot(env, r.scopeId, identity);
}

export const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The answer for `scopeRoot`'s passkey refusals: `409 sign_in_removed` (the removal is in force) or
 * `503 near_unavailable` (the chain couldn't say). Null for any other error, which the caller answers as before.
 */
export function rootRefusal(ctx: Ctx, err: unknown): Response | null {
  if (err instanceof SignInRemoved) return reject(ctx, 409, 'sign_in_removed', 'This sign-in was removed from its wallet');
  if (err instanceof SignInUnread) return reject(ctx, 503, 'near_unavailable', 'Could not confirm the account on NEAR, try again', { 'retry-after': '2' });
  return null;
}

/** The passkey's removal in this scope is in force: Home acts on nothing of that wallet for it. */
export class SignInRemoved extends Error {}
/** The chain couldn't say whether a passkey's removal is in force (a read failed, or the two providers disagree). */
export class SignInUnread extends Error {}

/** Whether `view` says the identity's own removal is in force, or due by `now` (see the top of this file). */
const removedIn = (view: IdentityView, now: number): boolean => {
  const r = view.retirement;
  // Only a root can be removed (`get_identity` reports its account root's removal; a passkey is never a member today).
  if (view.status !== 'own' || !r) return false;
  return r.inForce || r.effectiveAtMs <= now;
};

/**
 * For a passkey identity: resolves when the chain says its removal in `scopeId` is not in force; throws `SignInRemoved`
 * when it is and `SignInUnread` when it can't be read or the first two RPC providers disagree (one endpoint: that one).
 * Never cached. Any other provider resolves at once (only a passkey can be removed).
 */
export async function assertSignInKept(env: Env, scopeId: string, identity: Pick<HomeIdentity, 'provider' | 'sub'>, now: number): Promise<void> {
  if (identity.provider !== PASSKEY_PROVIDER) return;
  const args = { scope_id: scopeId, provider: identity.provider, sub: identity.sub };
  let removed: boolean[];
  try {
    const urls = rpcEndpoints(env).slice(0, 2);
    if (urls.length < 2) removed = [removedIn(await getIdentity(env, scopeId, identity.provider, identity.sub), now)];
    else {
      removed = await Promise.all(
        urls.map(async (url) => removedIn(parseIdentity(await nearRpcEndpoint(url, { health: new RpcHealth(), viewTimeoutMs: VIEW_TIMEOUT_MS }).view<unknown>(env.SIGNER_ACCOUNT, 'get_identity', args)), now)),
      );
    }
  } catch {
    throw new SignInUnread('get_identity');
  }
  if (removed.some((r) => r !== removed[0])) throw new SignInUnread('get_identity disagrees');
  if (removed[0]) throw new SignInRemoved();
}
