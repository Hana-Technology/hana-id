// An app's Email login (build plan batch 9, D444, D447; `GET …/apps/:app/email`): whether users can sign in with email,
// the steps to turn it on (a fresh sign-in for the app's setting; an on-chain owner adds the scope's email client,
// timelocked, then an owner executes it), turning it off at once, and the app's own mail deliverability. A viewer sees
// the state and the numbers; every control says why it isn't offered. Both steps' confirmations come back here (D711).
// While the change waits out the timelock, one timer to its unlock time on the server's clock re-reads the page once
// (so does coming back to a hidden tab after that time), so Execute appears without a reload and without polling (D713).
import type { AppEmailAnswer, DeliverabilityDay } from '@hana-id/console-core';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { postJson, apiPath } from '../../api.ts';
import { clockTime, useApi, useStepUp, useWrite } from '../../lib.tsx';
import { useToast } from '../../toast.tsx';
import { Badge, Callout, ConfirmButton, Empty, ErrorNote, IconMail, Loading, Panel, Stats, StepUpHint, Why, WriteNote } from '../../ui.tsx';
import { clockOffset, isEmailOnly, useApp, useReloadAt } from '../Apps.tsx';
import { useIds } from '../../route-ids.tsx';
import { ON_CHAIN_OWNER, SETTINGS_ARE, SETTINGS_PAGE } from './ChainOwner.tsx';

const pct = (a: number, b: number): string => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : 'none sent');

function Deliverability({ d }: { d: AppEmailAnswer['deliverability'] }) {
  if ('unavailable' in d) return <Why>Mail numbers are unavailable right now. The email issuer didn’t answer; try again in a moment.</Why>;
  const days = d.days.filter((x) => x.sent + x.bounced + x.complained + x.refused > 0);
  if (days.length === 0)
    return (
      <Empty title="No mail sent yet" icon={<IconMail className="ic" />}>
        <p>Sent, bounced and complained codes appear here per day once users sign in with email. Addresses are never shown.</p>
      </Empty>
    );
  const total = days.reduce<Omit<DeliverabilityDay, 'day'>>((t, x) => ({ sent: t.sent + x.sent, bounced: t.bounced + x.bounced, complained: t.complained + x.complained, refused: t.refused + x.refused }), { sent: 0, bounced: 0, complained: 0, refused: 0 });
  return (
    <>
      <Stats
        label="The last 14 days"
        items={[
          { label: 'Codes sent', value: total.sent },
          { label: 'Bounced', value: pct(total.bounced, total.sent) },
          { label: 'Spam complaints', value: pct(total.complained, total.sent) },
        ]}
      />
      <div className="jp-table-wrap tall">
        <table className="jp-table">
          <thead>
            <tr>
              <th>Day (UTC)</th>
              <th className="num">Sent</th>
              <th className="num">Bounced</th>
              <th className="num">Complaints</th>
              <th className="num">Refused by limits</th>
            </tr>
          </thead>
          <tbody>
            {days.map((x) => (
              <tr key={x.day}>
                <td className="mono">{x.day}</td>
                <td className="num">{x.sent}</td>
                <td className="num">{x.bounced}</td>
                <td className="num">{x.complained}</td>
                <td className="num">{x.refused}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">The last 14 days. A bounce or complaint counts when the mail provider reports it, usually within minutes.</p>
    </>
  );
}

export function EmailLogin() {
  const { org } = useIds('org');
  const ctl = useApp();
  const { app, owner, frozen } = ctl;
  const emailOnly = isEmailOnly(app);
  const r = useApi<AppEmailAnswer>(apiPath`/api/orgs/${org}/apps/${app.id}/email`);
  // Both steps' confirmations come back to this tab (D711).
  const step = useStepUp(org, { page: 'email', appId: app.id });
  const off = useWrite();
  const exec = useWrite();
  const toast = useToast();
  const a = r.data;
  // The server's clock, measured against this answer as it arrives; without its `now`, the app read's (D701).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const offset = useMemo(() => (a && typeof a.now === 'number' ? clockOffset(a.now, Date.now()) : ctl.serverNow() - Date.now()), [a]);
  const pending = a && !('unavailable' in a.scope) ? a.scope.pending : null;
  // Waiting out the timelock: one re-read at the unlock time, when the server answers `executable` (D713). No polling:
  // an answer that says "not yet" for a time already past on its own clock sets no timer (a reload reads it again).
  const answeredAt = a && typeof a.now === 'number' ? a.now : Number.NEGATIVE_INFINITY;
  useReloadAt(pending && !pending.executable && pending.unlockAt > answeredAt ? pending.unlockAt : null, r.reload, offset);

  if (r.error) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!a) return <Loading />;
  if (!a.available)
    return (
      <Panel title="Email login">
        <Callout tone="info">Email login isn’t offered in this environment yet.</Callout>
      </Panel>
    );

  const scope = 'unavailable' in a.scope ? null : a.scope;
  const state = !a.emailOn ? 'off' : !scope ? 'unknown' : scope.clientOnChain ? 'on' : scope.pending ? (scope.pending.executable ? 'ready' : 'waiting') : 'almost';
  const label =
    state === 'on' ? (
      <Badge tone="ok">{emailOnly ? 'Email only' : 'On'}</Badge>
    ) : state === 'off' ? (
      <Badge tone="neutral">Off</Badge>
    ) : state === 'waiting' ? (
      <Badge tone="warn">Waiting period</Badge>
    ) : state === 'ready' ? (
      <Badge tone="warn">Ready to execute</Badge>
    ) : state === 'almost' ? (
      <Badge tone="warn">One step left</Badge>
    ) : (
      <Badge tone="neutral">Unknown</Badge>
    );
  const scopePage = `/orgs/${org}/scopes/${a.scopeId}`;
  const executing = exec.busy;

  return (
    <div className="stack">
      <Panel title="Email login" description={`Let users sign in with a code sent to their email${emailOnly ? '' : ', as well as with Google'}.`}>
        <dl className="facts">
          <dt>Status</dt>
          <dd>{label}</dd>
        </dl>
        {!scope && <Why>Journear couldn’t read your wallet settings from the NEAR blockchain just now: try again in a moment.</Why>}
        {a.otherAppsEmailOn > 0 && <p className="muted small">{`${a.otherAppsEmailOn} other ${a.otherAppsEmailOn === 1 ? 'app' : 'apps'} sharing these wallet settings also ${a.otherAppsEmailOn === 1 ? 'uses' : 'use'} email login.`}</p>}
        {state !== 'on' && (
          <ol className="checklist">
            <li className={`step-item step-${a.emailOn ? 'done' : 'todo'}`}>
              <span className="check-n" aria-hidden="true">
                {a.emailOn ? '✓' : 1}
              </span>
              <div className="check-body">
                <p className="check-title">Turn email login on for this app</p>
                <p>{emailOnly ? 'This app’s own setting.' : 'This app’s own setting, in force as soon as you confirm it with a fresh Google sign-in. Users see email next to Google once step 2 is done too.'}</p>
                {!a.emailOn &&
                  (!owner ? (
                    <Why>Only owners can turn email login on.</Why>
                  ) : frozen ? (
                    <Why>Email login can’t be turned on while Journear has frozen the organisation.</Why>
                  ) : (
                    <>
                      <button type="button" className="jp-btn jp-btn-primary" disabled={step.busy} onClick={() => void step.start('app.settings', { appId: app.id, loginMethods: 'google,email' })}>
                        Review and confirm with Google
                      </button>
                      <StepUpHint email={ctl.email} />
                      <WriteNote error={step.error} />
                    </>
                  ))}
              </div>
            </li>
            <li className={`step-item step-${scope?.clientOnChain ? 'done' : scope?.pending ? 'partly' : 'todo'}`}>
              <span className="check-n" aria-hidden="true">
                {scope?.clientOnChain ? '✓' : 2}
              </span>
              <div className="check-body">
                <p className="check-title">Add email sign-in to your wallet settings</p>
                <p>
                  Your wallet settings ({SETTINGS_ARE}) list the ways users can sign in, kept on the NEAR blockchain and shown on the <Link to={scopePage}>{SETTINGS_PAGE}</Link>. This step adds Journear’s email sign-in there (client
                  ID: <span className="mono small">email:{a.scopeId}</span>). An on-chain owner proposes it; it then waits a set period, during which any on-chain owner can cancel it; after that, any owner clicks “Execute the change”.
                </p>
                {!a.emailOn && scope && !scope.clientOnChain && !scope.pending && <p className="muted small">Do step 1 first.</p>}
                {a.emailOn &&
                  scope &&
                  !scope.clientOnChain &&
                  !scope.pending &&
                  (!owner ? (
                    <Why>Only owners can propose this.</Why>
                  ) : frozen ? (
                    <Why>This can’t be proposed while Journear has frozen the organisation.</Why>
                  ) : !scope.youAreOnChainOwner ? (
                    <Why>
                      You can’t do this step here. Only an {ON_CHAIN_OWNER} can, and your Google account isn’t one. Ask one of the on-chain owners listed on the <Link to={scopePage}>{SETTINGS_PAGE}</Link>; if none of them is an owner of your organisation, contact Journear.
                    </Why>
                  ) : (
                    <>
                      <button type="button" className="jp-btn jp-btn-primary" disabled={step.busy} onClick={() => void step.start('owner_action', { scopeId: a.scopeId, method: 'propose_change', change: { kind: 'AddEmailClient' } })}>
                        Review and confirm with Google
                      </button>
                      <StepUpHint email={ctl.email} />
                      <WriteNote error={step.error} />
                    </>
                  ))}
                {scope?.pending && (
                  <>
                    {scope.pending.executable ? (
                      <p>The waiting period is over: the change can be executed now.</p>
                    ) : (
                      <>
                        <p className="strong">You can execute this from {clockTime(scope.pending.unlockAt, Date.now() + offset)}.</p>
                        <p className="muted small">Proposed. This page checks again at that time: you don’t need to reload it.</p>
                      </>
                    )}
                    {scope.pending.executable &&
                      (!owner ? (
                        <Why>Only owners can execute the change.</Why>
                      ) : frozen ? (
                        <Why>The change can’t be executed while Journear has frozen the organisation.</Why>
                      ) : (
                        <button
                          type="button"
                          className="jp-btn jp-btn-primary"
                          disabled={executing}
                          onClick={() =>
                            void exec.run(async () => {
                              await postJson(apiPath`/api/orgs/${org}/scopes/${a.scopeId}/execute`, { changeId: scope.pending!.changeId });
                              toast(a.emailOn ? 'Executed: users of this app can now sign in with email.' : 'Executed: your wallet settings now accept email sign-in. This app still needs step 1 before its users are offered email.');
                              r.reload();
                            })
                          }
                        >
                          {executing && <span className="spin" aria-hidden="true" />}
                          {executing ? 'Executing…' : 'Execute the change'}
                        </button>
                      ))}
                    <WriteNote error={exec.error} />
                  </>
                )}
              </div>
            </li>
          </ol>
        )}
        {state === 'on' && <p>Users of this app can sign in with a code sent to their email. You see a user’s email address only if they share it with your app (Login &amp; sessions).</p>}
        {/* Its only way to sign in: the server refuses to turn it off. */}
        {a.emailOn && !emailOnly && (
          <div className="form-actions">
            {!owner ? (
              <Why>Only owners can turn email login off.</Why>
            ) : (
              <ConfirmButton
                label="Turn email login off for this app"
                confirm="Turn off"
                detail="Users stop being offered email at once; those signed in stay signed in until their session ends."
                busy={off.busy}
                onConfirm={() =>
                  void off.run(async () => {
                    await postJson(apiPath`/api/orgs/${org}/apps/${app.id}/off`, { what: 'email', expectedVersion: app.settingsVersion });
                    toast('Email login is off for this app.');
                    r.reload();
                    ctl.reload();
                  })
                }
              />
            )}
            <WriteNote error={off.error} />
          </div>
        )}
        {!a.emailOn && scope?.clientOnChain && (
          <div className="form-actions">
            {a.otherAppsEmailOn > 0 ? (
              <Why>Email sign-in stays in your wallet settings while another app sharing them uses it.</Why>
            ) : !owner ? (
              <Why>Only owners can remove email sign-in from your wallet settings.</Why>
            ) : !scope.youAreOnChainOwner ? (
              <Why>
                You can’t remove email sign-in here. Only an {ON_CHAIN_OWNER} can, and your Google account isn’t one. Ask one of the on-chain owners listed on the <Link to={scopePage}>{SETTINGS_PAGE}</Link>, or contact Journear.
              </Why>
            ) : (
              <>
                <ConfirmButton
                  label="Remove email sign-in from your wallet settings"
                  confirm="Continue"
                  detail="At once, for every app sharing these wallet settings. Adding it back means another waiting period."
                  busy={step.busy}
                  onConfirm={() => void step.start('owner_action', { scopeId: a.scopeId, method: 'remove_client', aud: `email:${a.scopeId}` })}
                />
                <WriteNote error={step.error} />
              </>
            )}
          </div>
        )}
      </Panel>
      <Panel title="Email deliverability" description="Your app’s own mail per day: only counts, never an address.">
        <Deliverability d={a.deliverability} />
      </Panel>
    </div>
  );
}
