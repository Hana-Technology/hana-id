// Where a session's identity stands before a session-opening relay (/v1/sessions, /v1/login; batch 6 review M1, L5):
// a pending member's session can only panic on chain (`Sign-in method link is pending`), so it is refused here, and the
// derivation path a member's session opens is its account root's, not its own (exports and the usage uid key on it).
// Used only once links can exist (`get_config().links_open`, cached): on a contract before v3, or before the owner
// accepted the pre-v3 wallets, no identity is a member (its `get_identity`, read beside `get_config` since D979, is
// then dropped unused). Fails open (the identity's own path,
// not pending) when the view can't be read: this only saves gas, the contract decides.
import { identityRoot } from '@hana-id/core/identity';
import type { Env } from './env.ts';
import { getIdentity } from './link-views.ts';
import { settle } from './settle.ts';
import { getConfig } from './views.ts';

export interface SessionStanding {
  /** A pending member: every session it opens panics until the link activates or is cancelled. */
  pending: boolean;
  /** The path the session derives: `{scope}#{root provider}#{root sub}#{key_index}` for a member, else its own. */
  path: string;
  /**
   * The chain answered (or links can't exist yet, so every identity is its own): `path` and `pending` are the chain's.
   * False when the read failed and the standing is the fail-open guess (the wallet directory then writes nothing).
   */
  confirmed: boolean;
  /**
   * Whether the chain records this identity as having derived in the scope (`get_identity().opened`). Absent when links
   * aren't open, so the view wasn't read: nothing is known then.
   */
  opened?: boolean;
  /** The identity's own view, when it was read: the account root of a member and its link's activation time. */
  member?: { root: { provider: string; sub: string }; effectiveAtMs: number | null };
}

/**
 * Why a Google or email sign-in may not open a session outside `/v1/login`: only that route checks a new wallet against
 * the person's other sign-in (one-wallet.ts), so the others open wallets that exist and nothing else. Null when it may.
 * Unlike a pending link this fails closed: a chain that can't say is `near_unavailable`, never "it exists".
 */
export function noWalletYet(s: Pick<SessionStanding, 'confirmed' | 'opened' | 'member'>): { status: number; code: string; error: string } | null {
  if (!s.confirmed || (s.opened === undefined && !s.member)) return { status: 502, code: 'near_unavailable', error: 'Could not read this identity' };
  return s.member || s.opened === true ? null : { status: 409, code: 'wallet_not_open', error: 'This sign-in has no wallet here yet: open it with /v1/login' };
}

/**
 * The same for a derive by a session that never derived: whether the account root its path names has a wallet in the
 * scope. A session that has derived is past this (its wallet exists), so a key step that failed can be repeated. A
 * passkey's path is not asked about: it has no address, and only `/v1/login` opens passkey sessions.
 */
export async function pathNotOpen(env: Env, scopeId: string, path: string): Promise<{ status: number; code: string; error: string } | null> {
  const root = identityRoot(path, scopeId);
  if (root && root.provider !== 'google' && root.provider !== 'email') return null;
  const read = root ? await settle(getIdentity(env, scopeId, root.provider, root.sub)) : null;
  return noWalletYet({ confirmed: read?.ok === true, ...(read?.ok ? { opened: read.value.opened } : {}) });
}

export async function sessionStanding(env: Env, scopeId: string, provider: string, sub: string, keyIndex: number): Promise<SessionStanding> {
  const own: SessionStanding = { pending: false, path: `${scopeId}#${provider}#${sub}#${keyIndex}`, confirmed: true };
  // D979: `get_identity` is read beside `get_config` (it takes only the verified token's `sub`, which the caller passes);
  // its answer, or its failure, counts only once `get_config` says links are open, as when it was read after.
  const viewRead = settle(getIdentity(env, scopeId, provider, sub));
  try {
    if (!(await getConfig(env)).links_open) return own;
    const read = await viewRead;
    if (!read.ok) throw read.error;
    const view = read.value;
    if (view.status === 'pending') return { ...own, pending: true };
    if (view.status === 'member' && view.root) {
      return { pending: false, path: `${scopeId}#${view.root.provider}#${view.root.sub}#${keyIndex}`, confirmed: true, member: { root: view.root, effectiveAtMs: view.effectiveAtMs } };
    }
    return { ...own, opened: view.opened };
  } catch {
    return { ...own, confirmed: false };
  }
}
