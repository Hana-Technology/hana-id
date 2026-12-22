// Whether the signed-in owner can propose the app's changes that need an on-chain owner of its scope: adding origins,
// setting an auto-approve policy, turning raw signing on and proposing request labels. The API checks the fresh
// sign-in's Google account against the scope's owners on chain (an organisation owner who isn't one is refused,
// `not_owner`), so a form that would end that way is replaced by a short note: what you can't do, why, and what to do
// next (D954). Read from the scope page's own route (`GET /api/orgs/:org/scopes/:scope`, one NEAR view), and only for
// an owner of an active organisation. Partners call a scope "wallet settings" (PlatformKeys.tsx), and its page the
// wallet settings page (D955): every link to it uses SETTINGS_PAGE.
import { Link } from 'react-router';
import { type ApiError, apiPath } from '../../api.ts';
import { useApi } from '../../lib.tsx';
import { ErrorNote, Loading, Why } from '../../ui.tsx';

type Owner = { kind: 'near'; accountId: string } | { kind: 'member'; userId: string; email: string; orgOwner: boolean } | { kind: 'other_google' } | { kind: 'other'; provider: string };

interface ScopeOwners {
  scope: { id: string; owners: Owner[] };
  drift?: { missingOnChain: unknown[] };
  youAreOnChainOwner: boolean;
}

export interface ChainOwner {
  state: 'off' | 'loading' | 'yes' | 'no' | 'error';
  owners: Owner[];
  /** The organisation's owners who aren't on-chain owners (the answer's drift), for the 5-owner line; null when unknown. */
  missing: number | null;
  error?: ApiError | undefined;
  reload: () => void;
}

/** The on-chain owner check for `scopeId`; `enabled` false (a viewer, a frozen org, a deleted app) reads nothing. */
export function useChainOwner(org: string, scopeId: string, enabled: boolean): ChainOwner {
  const r = useApi<ScopeOwners>(enabled ? apiPath`/api/orgs/${org}/scopes/${scopeId}` : null);
  if (!enabled) return { state: 'off', owners: [], missing: null, reload: r.reload };
  if (r.error) return { state: 'error', owners: [], missing: null, error: r.error, reload: r.reload };
  if (!r.data) return { state: 'loading', owners: [], missing: null, reload: r.reload };
  const missing = Array.isArray(r.data.drift?.missingOnChain) ? r.data.drift.missingOnChain.length : null;
  return { state: r.data.youAreOnChainOwner ? 'yes' : 'no', owners: r.data.scope.owners, missing, reload: r.reload };
}

function ownerName(o: Owner): string {
  if (o.kind === 'member') return o.orgOwner ? o.email : `${o.email} (not an owner in the console)`;
  if (o.kind === 'near') return `the NEAR account ${o.accountId}`;
  if (o.kind === 'other_google') return 'a Google account outside your organisation';
  return `an account of another kind (${o.provider})`;
}

/** "a", "a or b", "a, b or c". */
export function anyOf(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

/** The term, explained once, as every note below uses it (D954). */
export const ON_CHAIN_OWNER = 'on-chain owner (an account allowed to change this app’s wallet settings)';

/** The scope page's one name (D955): its title, and the text of every link to it. */
export const SETTINGS_TITLE = 'Wallet settings';
export const SETTINGS_PAGE = 'wallet settings page';
/** What wallet settings are, where a page explains them (D955): the console's plain word for a scope. */
export const SETTINGS_ARE = 'shared by the apps that give each user the same wallet';
/** A scope's most on-chain owners: "set the on-chain owners to your organisation's owners" is refused above it. */
export const MAX_CHAIN_OWNERS = 5;

/**
 * The line for an owner who isn't an on-chain owner when making them one is refused (D955): setting the on-chain owners
 * to the organisation's owners keeps every NEAR account owner too (D353), and more than 5 is refused. `missing`: the
 * organisation's owners who aren't on-chain owners; null (not known) or 5 or fewer: no line.
 */
export function tooManyOwners(owners: Owner[], missing: number | null): string | null {
  const n = ownersAfterSet(owners, missing);
  if (n === null || n <= MAX_CHAIN_OWNERS) return null;
  const near = owners.filter((o) => o.kind === 'near').length;
  return near > 0
    ? `There can be at most ${MAX_CHAIN_OWNERS} on-chain owners, and your organisation’s owners plus the NEAR accounts that are on-chain owners come to ${n}, so making you one is refused until there are fewer.`
    : `There can be at most ${MAX_CHAIN_OWNERS} on-chain owners, and your organisation has ${n} owners, so making you one is refused until it has ${MAX_CHAIN_OWNERS} or fewer.`;
}

/**
 * How many on-chain owners "set the on-chain owners to your organisation's owners" would make, counted as the server
 * counts them (actions.ts): the scope's NEAR owners plus the organisation's owners now (on chain already, or `missing`
 * from it). Null when the answer doesn't say.
 */
export function ownersAfterSet(owners: Owner[], missing: number | null): number | null {
  if (missing === null) return null;
  return owners.filter((o) => o.kind === 'near').length + missing + ownersWhoCanAct(owners).length;
}

/** The same limit, for the on-chain owner who would propose it (D955): null at 5 or fewer. */
export function tooManyToSet(owners: Owner[], missing: number | null): string | null {
  const n = ownersAfterSet(owners, missing);
  if (n === null || n <= MAX_CHAIN_OWNERS) return null;
  return `There can be at most ${MAX_CHAIN_OWNERS} on-chain owners, and that would make ${n}, so this is refused until your organisation has fewer owners.`;
}

/** The owners of the organisation who are on-chain owners too: they can do it, or add you (D954 case a). */
export function ownersWhoCanAct(owners: Owner[]): string[] {
  return owners.flatMap((o) => (o.kind === 'member' && o.orgOwner ? [o.email] : []));
}

/**
 * What stands in for a control that needs an on-chain owner: loading, the read's error, or the note (D954). `cant`:
 * what you can't do ("You can’t add web addresses here"); `doIt`: what another owner would do ("add them");
 * `journear`: what Journear does instead when no owner of the organisation is an on-chain owner (case b), or nothing
 * when Journear has no way to do it for the partner.
 */
export function ChainOwnerGate({ chain, org, scopeId, cant, doIt, journear }: { chain: ChainOwner; org: string; scopeId: string; cant: string; doIt: string; journear?: string }) {
  if (chain.state === 'loading') return <Loading label="Checking who can change this app’s wallet settings…" />;
  if (chain.state === 'error' && chain.error) return <ErrorNote error={chain.error} onRetry={chain.reload} />;
  const able = ownersWhoCanAct(chain.owners);
  const scopeLink = <Link to={`/orgs/${org}/scopes/${scopeId}`}>{SETTINGS_PAGE}</Link>;
  const limit = tooManyOwners(chain.owners, chain.missing);
  if (able.length > 0)
    return (
      <Why>
        {cant}. Only an {ON_CHAIN_OWNER} can, and your Google account isn’t one. Ask {anyOf(able)} to {doIt}, or to make you an on-chain owner on the {scopeLink}; after a waiting period, any owner (you too) clicks Execute on that page.
        {limit ? ` ${limit}` : ''}
      </Why>
    );
  const names = chain.owners.map(ownerName);
  return (
    <Why>
      {cant}. Only an {ON_CHAIN_OWNER} can, and no owner of your organisation is one
      {names.length ? `: this app’s on-chain ${names.length === 1 ? 'owner is' : 'owners are'} ${names.join(', ')}` : ''}. {journear ?? 'For now, contact Journear about it.'}
    </Why>
  );
}

/** A client's name by its provider, before its id: Google's (and an answer without a provider), ours, or the raw provider. */
export function clientName(provider: unknown): string {
  if (provider === 'email') return 'Journear’s email client';
  if (provider === 'passkey') return 'Journear’s passkey client';
  if (provider === 'google' || provider === undefined) return 'the Google client';
  return `the client ${String(provider)}`;
}

/** The way to sign in that a client stands for, where the page lists them. */
export function signInName(provider: string): string {
  if (provider === 'email') return 'Journear’s email sign-in';
  if (provider === 'passkey') return 'Journear’s passkey sign-in';
  if (provider === 'google') return 'Google sign-in';
  return provider;
}

/**
 * What an owner reads before the last Google sign-in goes, from the server's `googleRemovalWarning` alone: one sentence,
 * or null for none (and for an older server, which doesn't say).
 */
export const googleRemovalText = (warning: unknown): string | null =>
  warning === 'stops_all_sign_in'
    ? 'This stops all sign-in, email too.'
    : warning === 'locks_out_google_users'
      ? 'People who use Google to sign in will be locked out. Turning it back on can take 24 hours.'
      : null;
