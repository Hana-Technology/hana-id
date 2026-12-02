// Whether the signed-in owner can propose the app's changes that need an on-chain owner of its scope: adding origins,
// setting an auto-approve policy, turning raw signing on and proposing request labels. The API checks the fresh
// sign-in's Google account against the scope's owners on chain (an organisation owner who isn't one is refused,
// `not_owner`), so a form that would end that way is replaced by a short note: what you can't do, why, and what to do
// next (D954). Read from the scope page's own route (`GET /api/orgs/:org/scopes/:scope`, one NEAR view), and only for
// an owner of an active organisation. Partners call a scope "wallet settings" (PlatformKeys.tsx).
import { Link } from 'react-router';
import { type ApiError, apiPath } from '../../api.ts';
import { useApi } from '../../lib.tsx';
import { ErrorNote, Loading, Why } from '../../ui.tsx';

type Owner = { kind: 'near'; accountId: string } | { kind: 'member'; userId: string; email: string; orgOwner: boolean } | { kind: 'other_google' } | { kind: 'other'; provider: string };

interface ScopeOwners {
  scope: { id: string; owners: Owner[] };
  youAreOnChainOwner: boolean;
}

export interface ChainOwner {
  state: 'off' | 'loading' | 'yes' | 'no' | 'error';
  owners: Owner[];
  error?: ApiError | undefined;
  reload: () => void;
}

/** The on-chain owner check for `scopeId`; `enabled` false (a viewer, a frozen org, a deleted app) reads nothing. */
export function useChainOwner(org: string, scopeId: string, enabled: boolean): ChainOwner {
  const r = useApi<ScopeOwners>(enabled ? apiPath`/api/orgs/${org}/scopes/${scopeId}` : null);
  if (!enabled) return { state: 'off', owners: [], reload: r.reload };
  if (r.error) return { state: 'error', owners: [], error: r.error, reload: r.reload };
  if (!r.data) return { state: 'loading', owners: [], reload: r.reload };
  return { state: r.data.youAreOnChainOwner ? 'yes' : 'no', owners: r.data.scope.owners, reload: r.reload };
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
  const scopeLink = <Link to={`/orgs/${org}/scopes/${scopeId}`}>on-chain owners page</Link>;
  if (able.length > 0)
    return (
      <Why>
        {cant}. Only an {ON_CHAIN_OWNER} can, and your Google account isn’t one. Ask {anyOf(able)} to {doIt}, or to make you an on-chain owner on the {scopeLink}; after a waiting period, any owner (you too) clicks Execute on that page.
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
