// A scope on chain (`GET /api/orgs/:org/scopes/:scope`; docs/batch-c-spec.md "On-chain owner actions", "Owner drift"):
// its owners (members by address, never a Google account id), clients, shared login and pending changes, owner drift
// with a SetOwners proposal, and the owner actions (each a fresh sign-in whose token the contract checks). AddClient
// needs a client proof from the client itself: the helper is a download the partner opens on one of the client's own
// origins, and the pasted token is accepted only after the warning that it becomes public on chain. A pending change is
// judged on the server's clock, and the page re-reads once when the next one unlocks (D701, D713). Partners read it as
// the "wallet settings page" (D955): no "scope", "contract" or "timelock" in what it says; the ID is a labelled value.
import { useMemo, useState } from 'react';
import { postJson, apiPath, withQuery } from '../api.ts';
import { relative, useApi, useNow, useOrg, useStepUp, useWrite, when } from '../lib.tsx';
import { Callout, ConfirmButton, CopyButton, ErrorNote, Loading, PageHeader, Panel, StepUpHint, Why, WriteNote } from '../ui.tsx';
import { clockOffset, useReloadAt } from './Apps.tsx';
import { useIds } from '../route-ids.tsx';
import { SETTINGS_ARE, SETTINGS_TITLE, anyOf, clientName, googleRemovalText, ownersWhoCanAct, signInName, tooManyOwners, tooManyToSet } from './app/ChainOwner.tsx';

type Owner = { kind: 'near'; accountId: string } | { kind: 'member'; userId: string; email: string; orgOwner: boolean } | { kind: 'other_google' } | { kind: 'other'; provider: string };

interface ScopeAnswer {
  scope: {
    id: string;
    actionNonce: number;
    allowShared: boolean;
    /** `googleRemovalWarning`: what to say before this Google client goes (`googleRemovalText`). */
    clients: { provider: string; aud: string; googleRemovalWarning?: string | null }[];
    /** The same before shared login is turned off. */
    sharedLoginRemovalWarning?: string | null;
    owners: Owner[];
    pending: { id: number; change: Record<string, unknown>; unlockAt: number; executable: boolean }[];
  };
  drift: { hasDrift: boolean; missingOnChain: { userId: string; email: string }[]; notOrgOwners: { userId: string; email: string }[]; unknownOnChain: number };
  youAreOnChainOwner: boolean;
  /** Email is the only way to sign in here (an older server leaves it out): nothing about Google is shown. */
  emailOnly?: boolean;
  /** The server couldn't read how users sign in (an older one leaves it out): said so, with only what stops a way to sign in. */
  signInUnread?: boolean;
  /** The Worker's clock when it judged `executable` (D701). */
  now?: number;
}

function ownerText(o: Owner): string {
  if (o.kind === 'near') return `NEAR account ${o.accountId}`;
  if (o.kind === 'member') return `${o.email}${o.orgOwner ? '' : ' (not an owner in the console)'}`;
  if (o.kind === 'other_google') return 'A Google account that isn’t a member of this organisation';
  return `An owner of another kind (${o.provider})`;
}

function changeText(c: Record<string, unknown>): string {
  if (c.kind === 'AddClient') return `Add ${clientName(c.provider)} ${String(c.aud)}`;
  if (c.kind === 'SetAllowShared') return 'Turn shared login on';
  if (c.kind === 'SetOwners') return `Set the on-chain owners to: ${((c.owners as Owner[]) ?? []).map(ownerText).join('; ')}`;
  return 'Unknown change';
}

/** The pasted proof, the PII warning and the AddClient action. */
function AddClient({ org, scopeId, start, busy }: { org: string; scopeId: string; start: (kind: string, params: unknown) => Promise<void>; busy: boolean }) {
  const [aud, setAud] = useState('');
  const [proof, setProof] = useState('');
  const [accepted, setAccepted] = useState(false);
  const valid = /^[0-9]{1,32}-[0-9a-z]{1,64}\.apps\.googleusercontent\.com$/u.test(aud.trim());
  return (
    <div className="editor">
      <h3>Add your own Google client</h3>
      <p className="muted small">Your own client shows your app on Google’s consent screen (partner guide, section 6). Adding it waits a set period first; then any owner clicks Execute below.</p>
      <ol className="steps">
        <li>
          <label>
            The client id <input className="jp-input mono" value={aud} onChange={(e) => setAud(e.target.value)} placeholder="123-abc.apps.googleusercontent.com" />
          </label>
        </li>
        <li>
          {valid ? (
            <a href={withQuery(apiPath`/api/orgs/${org}/scopes/${scopeId}/client-proof-helper`, { clientId: aud.trim() })} download>
              Download the client-proof helper
            </a>
          ) : (
            <span className="muted">Download the client-proof helper (enter the client id first)</span>
          )}
          , host it on one of that client’s origins, register its address as a redirect URI of the client, open it and sign in.
        </li>
        <li>
          <label>
            Paste the token it shows <textarea className="jp-input mono" rows={4} value={proof} onChange={(e) => setProof(e.target.value.trim())} />
          </label>
        </li>
      </ol>
      <Callout tone="warn" role="note">
        This token becomes <strong>public on the NEAR blockchain</strong> once the change is sent. It identifies the Google account that signed in on the helper page (its account id for your client).
        Journear accepts it only without an email address, name or Workspace domain in it, but the account id stays public for good: use an account you are content to have recorded, such as a team
        account.
      </Callout>
      <label className="jp-check">
        <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} /> I understand the token becomes public on the NEAR blockchain
      </label>
      <button
        type="button"
        className="jp-btn jp-btn-primary btn-wrap"
        disabled={busy || !valid || !proof || !accepted}
        onClick={() => void start('owner_action', { scopeId, method: 'propose_change', change: { kind: 'AddClient', aud: aud.trim(), clientProof: proof, piiWarningAccepted: true } })}
      >
        Propose adding the client (confirm with Google)
      </button>
    </div>
  );
}

export function ScopePage() {
  const { org, scope } = useIds('org', 'scope');
  const ctx = useOrg();
  const r = useApi<ScopeAnswer>(apiPath`/api/orgs/${org}/scopes/${scope}`);
  const step = useStepUp(org, { page: 'scope' });
  const w = useWrite();
  useNow(30_000); // the countdowns
  // The server's clock (D701): one re-read when the next waiting change unlocks, so its Execute appears (D713).
  const offset = useMemo(() => clockOffset(r.data?.now, Date.now()), [r.data]);
  const answeredAt = typeof r.data?.now === 'number' ? r.data.now : Number.NEGATIVE_INFINITY;
  const locked = (r.data?.scope.pending ?? []).filter((p) => !p.executable && p.unlockAt > answeredAt).map((p) => p.unlockAt);
  useReloadAt(locked.length ? Math.min(...locked) : null, r.reload, offset);
  // Until the settings, and how users sign in, are read, only what is on chain names Google.
  const google = r.data !== undefined && r.data.emailOnly !== true && r.data.signInUnread !== true;
  const head = (
    <PageHeader
      back={{ to: `/orgs/${org}`, label: 'Apps' }}
      title={SETTINGS_TITLE}
      description={`Settings ${SETTINGS_ARE}, kept on the NEAR blockchain: who can change them${google ? ', which Google clients users sign in through,' : ''} and changes waiting to take effect. A change made here waits a set period, during which any on-chain owner can cancel it; then any owner clicks Execute to make it take effect. A change marked “at once” takes effect straight away.`}
    />
  );
  if (r.error)
    return (
      <>
        {head}
        <ErrorNote error={r.error} onRetry={r.reload} />
      </>
    );
  if (!r.data)
    return (
      <>
        {head}
        <Loading label="Reading the wallet settings…" />
      </>
    );
  const { scope: s, drift, youAreOnChainOwner } = r.data;
  const owner = ctx?.role === 'owner' && !ctx.frozen;
  const can = owner && youAreOnChainOwner;
  const act = (params: Record<string, unknown>) => void step.start('owner_action', { scopeId: s.id, ...params });
  const now = Date.now() + offset;
  // What stops a way to sign in, at once: also offered while how users sign in can't be read (a client being misused).
  const removeClient = (c: ScopeAnswer['scope']['clients'][number]) =>
    can && <ConfirmButton label="Remove" confirm="Remove at once (confirm with Google)" detail={googleRemovalText(c.googleRemovalWarning) ?? 'Users of this client can’t sign in any more.'} busy={step.busy} onConfirm={() => act({ method: 'remove_client', aud: c.aud })} />;
  const sharedLoginOff = (
    <>
      {can && s.allowShared && s.clients.length > 0 && <ConfirmButton label="Turn shared login off" confirm="Turn it off at once (confirm with Google)" detail={googleRemovalText(s.sharedLoginRemovalWarning) ?? 'Users can’t sign in through Journear’s shared clients to the apps sharing these wallet settings any more.'} busy={step.busy} onConfirm={() => act({ method: 'disable_shared_login' })} />}
      {can && s.allowShared && s.clients.length === 0 && <Why>Shared login can’t be turned off while there is no Google client of your own: users would have no way to sign in.</Why>}
    </>
  );
  const limit = tooManyOwners(s.owners, drift.missingOnChain.length);
  const limitToSet = tooManyToSet(s.owners, drift.missingOnChain.length);
  return (
    <>
      {head}
      <p className="muted small">
        ID: <code>{s.id}</code> <CopyButton value={s.id} label="wallet settings ID" /> · read from the NEAR blockchain just now
      </p>
      {owner && !youAreOnChainOwner && (
        <Callout tone="info">
          {ownersWhoCanAct(s.owners).length > 0
            ? `You can’t make changes on this page: only the on-chain owners below (the accounts allowed to change these wallet settings) can, and your Google account isn’t one. Ask ${anyOf(ownersWhoCanAct(s.owners))} to add you with “Propose: set the on-chain owners to your organisation’s owners”; after a waiting period, any owner, you too, clicks Execute under “Changes waiting to take effect”.${limit ? ` ${limit}` : ''}`
            : 'You can’t make changes on this page: only the on-chain owners below (the accounts allowed to change these wallet settings) can, and no owner of your organisation is one. For now, contact Journear about any change you need; Journear adds new web addresses for your apps.'}
        </Callout>
      )}
      {ctx?.role !== 'owner' && <Why>You’re a viewer: only owners who are also on-chain owners can change these wallet settings.</Why>}
      {ctx?.role === 'owner' && ctx.frozen && <Why>Changes are paused while Journear has frozen the organisation.</Why>}
      <div className="stack">
        <Panel title="On-chain owners" description={`The ${google ? 'Google accounts and NEAR ' : ''}accounts allowed to change these wallet settings.`}>
          <ul className="plain-list">
            {s.owners.map((o, i) => (
              <li key={i}>{!google && o.kind === 'other_google' ? 'An account that isn’t a member of this organisation' : ownerText(o)}</li>
            ))}
          </ul>
          {drift.hasDrift && (
            <Callout tone="warn" title="The on-chain owners differ from your organisation’s owners:">
              <ul>
                {drift.missingOnChain.map((m) => (
                  <li key={m.userId}>{m.email} is an owner of your organisation but not an on-chain owner</li>
                ))}
                {drift.notOrgOwners.map((m) => (
                  <li key={m.userId}>{m.email} is an on-chain owner but not an owner of your organisation</li>
                ))}
                {drift.unknownOnChain > 0 && <li>{drift.unknownOnChain} on-chain owner(s) aren’t members of this organisation</li>}
              </ul>
              {can && (
                <button type="button" className="jp-btn jp-btn-secondary btn-wrap" disabled={step.busy} onClick={() => act({ method: 'propose_change', change: { kind: 'SetOwners' } })}>
                  Propose: set the on-chain owners to your organisation’s owners (confirm with Google)
                </button>
              )}
              {can && limitToSet && <p className="small">{limitToSet}</p>}
            </Callout>
          )}
        </Panel>
        {google ? (
          <Panel title="Google clients" description="Your own Google clients that users sign in through (and Journear’s email client, once added).">
            <ul className="plain-list">
              {s.clients.map((c) => (
                <li key={`${c.provider}:${c.aud}`} className="row-between">
                  <span className="mono small">{c.aud}</span>
                  {removeClient(c)}
                </li>
              ))}
              {s.clients.length === 0 && <li className="muted">None of its own.</li>}
            </ul>
            <p>Shared login (Journear’s shared Google clients): {s.allowShared ? 'on' : 'off'}</p>
            {sharedLoginOff}
            {can && !s.allowShared && (
              <button type="button" className="jp-btn jp-btn-secondary btn-wrap" disabled={step.busy} onClick={() => act({ method: 'propose_change', change: { kind: 'SetAllowShared' } })}>
                Propose turning shared login on (confirm with Google)
              </button>
            )}
            {can && <AddClient org={org} scopeId={s.id} start={step.start} busy={step.busy} />}
          </Panel>
        ) : r.data.signInUnread ? (
          <Panel title="How users sign in">
            <p>
              Couldn’t read how users sign in.{' '}
              <button type="button" className="link-btn" onClick={r.reload}>
                Try again.
              </button>
            </p>
            {/* What the chain itself says is in force, each with its stop; nothing here adds a way to sign in. */}
            <ul className="plain-list">
              {s.clients.map((c) => (
                <li key={`${c.provider}:${c.aud}`} className="row-between">
                  <span>
                    {signInName(c.provider)} <span className="mono small">{c.aud}</span>
                  </span>
                  {removeClient(c)}
                </li>
              ))}
            </ul>
            {s.allowShared && <p>Shared login (Journear’s shared Google clients): on</p>}
            {sharedLoginOff}
          </Panel>
        ) : (
          <Panel title="How users sign in">
            <ul className="plain-list">
              {s.clients.map((c) => (
                <li key={`${c.provider}:${c.aud}`}>
                  {signInName(c.provider)} <span className="mono small">{c.aud}</span>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        <Panel title="Changes waiting to take effect">
          {s.pending.length === 0 ? (
            <p className="muted">None.</p>
          ) : (
            <div className="jp-table-wrap">
            <table className="jp-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Change</th>
                  <th scope="col">Ready from</th>
                  {owner && (
                    <th scope="col">
                      <span className="visually-hidden">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {s.pending.map((p) => (
                  <tr key={p.id}>
                    <td>{p.id}</td>
                    <td>{changeText(p.change)}</td>
                    <td>
                      {when(p.unlockAt)}
                      <div className="muted small">{p.executable ? 'Ready: any owner can click Execute' : relative(p.unlockAt, now)}</div>
                    </td>
                    {owner && (
                      <td className="cell-actions">
                        {can && <ConfirmButton label="Cancel" confirm="Cancel it at once (confirm with Google)" busy={step.busy} onConfirm={() => act({ method: 'cancel_change', changeId: p.id })} />}
                        {p.executable && (
                          <button
                            type="button"
                            className="jp-btn jp-btn-primary jp-btn-sm"
                            disabled={w.busy}
                            onClick={() =>
                              void w.run(async () => {
                                const out = await postJson<{ nearTx?: string }>(apiPath`/api/orgs/${org}/scopes/${s.id}/execute`, { changeId: p.id });
                                r.reload();
                                return `Executed${out.nearTx ? ` (NEAR transaction ${out.nearTx})` : ''}.`;
                              })
                            }
                          >
                            Execute
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </Panel>
        {can && (google || r.data.signInUnread || drift.hasDrift || s.pending.length > 0) && <StepUpHint email={ctx?.email} />}
        <WriteNote error={step.error ?? w.error} />
      </div>
    </>
  );
}
