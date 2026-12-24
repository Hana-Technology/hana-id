// A fresh sign-in's page (`/actions/:id`, docs/batch-c-spec.md "Fresh sign-in"): the action exactly as the server built
// it (the decoded view: what will be applied), when it takes effect, what the fresh sign-in is and which account to use,
// a "Confirm with Google" button while it is pending, and its outcome after the callback sends the browser back here.
// The confirmation is a Google sign-in whose nonce commits to this one action, so it can't be used for anything else.
import type { MeAnswer } from '@hana-id/console-core';
import { Link } from 'react-router';
import { confirmWithGoogle, apiPath } from '../api.ts';
import { relative, sessionSpan, useApi, useNow, useWrite, when } from '../lib.tsx';
import { explain } from '../messages.ts';
import { CONFIRM_WORDS, confirmedLine } from '../confirm-words.ts';
import { FRAME_WORDS } from '../frame-words.ts';
import { OWNER_CAN_REMOVE, worksWhen } from '../origin-words.ts';
import { Callout, ErrorNote, IconShield, IdnWarning, Loading, OriginText, PageHeader, Panel, WriteNote } from '../ui.tsx';
import { identityEmailLabel } from './app/Sessions.tsx';
import { clientName, googleRemovalText } from './app/ChainOwner.tsx';
import { ConsentPreview } from './Consent.tsx';
import { type DiffLine, DiffList, afterEmail, AccountLines } from '../labels/Diff.tsx';
import { useIds } from '../route-ids.tsx';

interface ActionAnswer {
  id: string;
  kind: string;
  status: 'pending' | 'ok' | 'failed' | 'expired';
  decoded: Record<string, unknown>;
  expiresAt: number;
  /** The page that started it (D711), a console path the server built from ids; checked again below before use. */
  returnTo?: unknown;
  outcome?: { status: string; code?: string; message?: string; nearTx?: string; [k: string]: unknown };
}

const TITLES: Record<string, string> = {
  'origin.add': 'Add web addresses',
  'policy.set': 'Set the auto-approve policy',
  'raw_sign.on': 'Turn raw signing on',
  'app.resume': 'Resume the app',
  'app.settings': 'Change the app’s session settings',
  owner_action: 'Change wallet settings',
  'member.invite': 'Invite a member',
  'member.role': 'Change a member’s role',
  'member.remove': 'Remove a member',
  'org.policy': 'Require a Google Workspace domain',
  'labels.set': 'Propose request labels',
  'labels.remove': 'Remove request labels',
  'platform.key_add': 'Register a platform key',
  'platform.key_accept': 'Accept a platform key',
  'platform.key_confirm': 'Confirm a platform key',
  'origin.confirm': 'Confirm web addresses',
};

const GUARDED = new Set(['origin.add', 'policy.set', 'raw_sign.on']);

type O = { origin: string; display: string; idn: boolean; frameOnly?: boolean };
const str = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v));

function OwnerChange({ change }: { change: Record<string, unknown> }) {
  if (change.kind === 'AddClient' && change.provider === 'email') return <p>Add Journear’s email client <span className="mono">{str(change.aud)}</span> to these wallet settings: users of the apps sharing them can then sign in with email.</p>;
  if (change.kind === 'AddClient') return <p>Add {clientName(change.provider)} <span className="mono">{str(change.aud)}</span> to these wallet settings.</p>;
  if (change.kind === 'SetAllowShared') return <p>Turn on shared login: users may sign in through Journear’s shared Google clients.</p>;
  if (change.kind === 'SetOwners') {
    const owners = (change.owners as Record<string, unknown>[]) ?? [];
    return (
      <>
        <p>Replace the on-chain owners with:</p>
        <ul>
          {owners.map((o, i) => (
            <li key={i}>{o.kind === 'member' ? `${str(o.email)} (member)` : o.kind === 'near' ? `NEAR account ${str(o.accountId)}` : 'a Google account that isn’t a member of this organisation'}</li>
          ))}
        </ul>
      </>
    );
  }
  return <p className="mono">{JSON.stringify(change)}</p>;
}

function settingText(k: string, v: unknown): string {
  if (k === 'persistence') return v === 'session' ? 'kept across reloads' : 'none';
  // Exact, to the second: the review says what will be saved (a length typed as 23.99 h is 23 h 59 min 24 s).
  if (k === 'sessionTtlMs' || k === 'idleTtlMs') return sessionSpan(Number(v), { exact: true });
  if (k === 'googleWebClientId') return v === null || v === undefined ? 'Journear’s shared client' : str(v);
  if (k === 'identityEmail') return identityEmailLabel(v).toLowerCase();
  if (k === 'loginMethods') return v === 'email' ? 'Email only' : v === 'google,email' ? 'on (Google and email)' : 'off (Google only)';
  return str(v);
}
const SETTING_LABEL: Record<string, string> = { loginMethods: 'Email login', persistence: 'Session persistence', sessionTtlMs: 'Session length', idleTtlMs: 'Idle timeout', googleWebClientId: 'Google web client', identityEmail: 'Email sharing' };

type PreviewFormat = { key: string; line: string; fields: { label: string; value: string }[] };
const appList = (v: unknown): string => (Array.isArray(v) ? (v as { id?: unknown; name?: unknown }[]).map((a) => str(a.name ?? a.id)).join(', ') : '');

/** D899: the review of a request labels change: what changes against what users see now, line by line (as text). */
export function LabelsReview({ d }: { d: Record<string, unknown> }) {
  const diff = (Array.isArray(d.diff) ? d.diff : []) as DiffLine[];
  const formats = ((d.preview as { formats?: unknown } | undefined)?.formats ?? []) as PreviewFormat[];
  const first = (Array.isArray(d.apps) ? (d.apps as { id?: unknown; name?: unknown }[]).map((a) => str(a.name ?? a.id)).sort()[0] : undefined) ?? 'Your app';
  const name = str((d.preview as { appName?: unknown } | undefined)?.appName ?? first);
  const raw = (d.preview as { accounts?: unknown } | undefined)?.accounts;
  const accounts = Array.isArray(raw) ? raw.map(str) : [];
  return (
    <>
      <p>
        For <strong>{appList(d.apps)}</strong>. These are the words the approval window shows your users for your app’s requests, as “{name} says: …”, always with “These are {name}’s words, not Journear’s.”
      </p>
      <h3 className="h-sub">What changes for users</h3>
      <DiffList diff={diff} />
      <h3 className="h-sub">What users would see (example values)</h3>
      <ul className="labels-lines">
        {formats.map((f) => (
          <li key={f.key}>
            <span className="labels-line">{f.line}</span>
            {f.fields.map((x) => (
              <span key={x.label} className="labels-line-row muted small">
                {x.label}: {x.value}
              </span>
            ))}
          </li>
        ))}
      </ul>
      <AccountLines accounts={accounts} />
    </>
  );
}

/** D918: a platform key as its action shows it: the label, the fingerprint and the wallet settings it is for. */
function KeyDecoded({ kind, d }: { kind: string; d: Record<string, unknown> }) {
  const scopes = Array.isArray(d.scopeIds) ? (d.scopeIds as unknown[]).map(str) : [];
  return (
    <>
      <p>
        {kind === 'platform.key_add'
          ? 'A key your organisation’s backend uses to manage its test apps on Journear Passport. Check that the fingerprint matches the one your backend team gave you.'
          : kind === 'platform.key_accept'
            ? 'Journear registered this key for your organisation. Accept it only if your backend team gave Journear this key: check the fingerprint with them.'
            : 'Confirm this key only if you know it is your organisation’s. Once you confirm, your backend can use it straight away.'}
      </p>
      <dl className="facts jp-kv key-facts">
        <dt>Label</dt>
        <dd>{str(d.label)}</dd>
        <dt>Fingerprint</dt>
        <dd className="mono">{str(d.thumbprint)}</dd>
        <dt>{scopes.length > 1 ? 'Wallet settings (scopes)' : 'Wallet settings (scope)'}</dt>
        <dd className="mono">{scopes.join(', ')}</dd>
      </dl>
    </>
  );
}

export function Decoded({ kind, d }: { kind: string; d: Record<string, unknown> }) {
  switch (kind) {
    case 'platform.key_add':
    case 'platform.key_accept':
    case 'platform.key_confirm':
      return <KeyDecoded kind={kind} d={d} />;
    case 'labels.set':
      return <LabelsReview d={d} />;
    case 'labels.remove':
      return (
        <Callout tone="warn">
          Remove the request labels of <strong>{appList(d.apps) || 'these apps'}</strong>, at once and for good: your users see the plain approval window for these requests from then on.{d.waiting ? ' The change waiting to go live is cancelled too.' : ''}
        </Callout>
      );
    case 'origin.add': {
      const add = (d.add as O[]) ?? [];
      const remove = (d.remove as O[]) ?? [];
      return (
        <>
          <p>
            App <strong className="app-name">{str(d.appName)}</strong>. Journear emails your organisation about the new web addresses. An owner can remove them at any time.
          </p>
          <ul className="decoded-list">
            {add.map((o) => (
              <li key={o.origin}>
                Add <OriginText {...o} />
                {o.frameOnly ? FRAME_WORDS.review : ''}
              </li>
            ))}
            {remove.map((o) => (
              <li key={o.origin}>
                Remove at once <OriginText {...o} />
              </li>
            ))}
          </ul>
          {add.some((o) => o.frameOnly) && <p className="muted small">{FRAME_WORDS.reviewNote}</p>}
          {add.some((o) => o.idn) && <IdnWarning />}
        </>
      );
    }
    case 'origin.confirm': {
      // D931: exactly the web addresses the owner ticked, each in full and decoded, and who asked for them.
      const list = (d.changes as O[] | undefined) ?? [];
      const app = str(d.appName);
      const by = d.proposedByKind === 'hana' ? 'Journear staff' : typeof d.keyLabel === 'string' ? `your backend (platform key “${d.keyLabel}”)` : 'your backend (its platform key)';
      return (
        <>
          <p className="app-name">
            App <strong>{app}</strong>. {CONFIRM_WORDS.intro(app)}
          </p>
          <p className="muted small">Asked for by {by}.</p>
          <ul className="decoded-list">
            {list.map((o) => (
              <li key={o.origin}>
                Confirm <OriginText {...o} />
                {o.frameOnly ? FRAME_WORDS.review : ''}
              </li>
            ))}
          </ul>
          {list.some((o) => o.idn) && <IdnWarning />}
        </>
      );
    }
    case 'policy.set':
      return (
        <>
          <p>
            App <strong className="app-name">{str(d.appName)}</strong>: policy “{str(d.label)}” <span className="mono small">{str(d.policyId)}</span>. It is announced, then active after the delay; users are asked to consent to it.
          </p>
          <ConsentPreview policy={d.policy} appName={str(d.appName)} parentOrigin={typeof d.parentOrigin === 'string' ? d.parentOrigin : null} sessionTtlMs={Number(d.sessionTtlMs)} />
        </>
      );
    case 'raw_sign.on':
      return (
        <Callout tone="warn">
          App <strong className="app-name">{str(d.appName)}</strong>: users will be asked to approve raw signatures (messages Journear can’t decode). Announced, then active after the delay.
        </Callout>
      );
    case 'app.resume':
      return (
        <p>
          Resume <strong className="app-name">{str(d.appName)}</strong> (clears your organisation’s suspension).{d.otherSuspensions === true && ' Journear’s suspension stays: the app stays suspended until Journear lifts it.'}
        </p>
      );
    case 'app.settings': {
      const c = (d.changes as Record<string, unknown>) ?? {};
      const from = (d.from as Record<string, unknown> | undefined) ?? {};
      return (
        <>
          <p>
            App <strong className="app-name">{str(d.appName)}</strong>:
          </p>
          <div className="jp-table-wrap">
          <table className="jp-table compact">
            <thead>
              <tr>
                <th scope="col">Setting</th>
                <th scope="col">Now</th>
                <th scope="col">Becomes</th>
              </tr>
            </thead>
            <tbody>
              {Object.keys(SETTING_LABEL)
                .filter((k) => k in c)
                .map((k) => (
                  <tr key={k}>
                    <td>{SETTING_LABEL[k]}</td>
                    <td className="muted">{k in from ? settingText(k, from[k]) : '—'}</td>
                    <td className="strong">{settingText(k, c[k])}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          </div>
        </>
      );
    }
    case 'owner_action':
      return (
        <>
          <p>
            Wallet settings ID: <span className="mono">{str(d.scopeId)}</span>. Journear sends it to the NEAR blockchain, where your confirmation with Google becomes public (it carries no email
            address).
          </p>
          {d.change !== undefined && d.method === 'propose_change' && <OwnerChange change={d.change as Record<string, unknown>} />}
          {d.method === 'cancel_change' && (
            <>
              <p>Cancel pending change #{str(d.changeId)}:</p>
              <OwnerChange change={d.change as Record<string, unknown>} />
            </>
          )}
          {d.method === 'remove_client' && <Callout tone="warn">{d.provider === 'email' ? 'Remove Journear’s email client from these wallet settings, at once: users of the apps sharing them stop being able to sign in with email.' : `Remove the Google client ${str(d.aud)} from these wallet settings, at once.`}</Callout>}
          {d.method === 'disable_shared_login' && <Callout tone="warn">Turn shared login off, at once: users can’t sign in through Journear’s shared clients to the apps sharing these wallet settings any more.</Callout>}
          {googleRemovalText(d.googleRemovalWarning) && <Callout tone="warn">{googleRemovalText(d.googleRemovalWarning)}</Callout>}
        </>
      );
    case 'member.invite':
      return (
        <p>
          Invite <strong>{str(d.email)}</strong> as {str(d.role)}. The link is emailed after the notice to every owner and your security contacts.
          {d.ownerWait === true && ' A new owner is a viewer for the first 24 hours; any owner can cancel that.'}
        </p>
      );
    case 'member.role':
      return (
        <p>
          Make <strong>{str(d.email)}</strong> {d.role === 'owner' ? 'an owner (a viewer for 24 hours first, cancellable by any owner)' : 'a viewer'}.
        </p>
      );
    case 'member.remove':
      return (
        <p>
          Remove <strong>{str(d.email)}</strong> from the organisation, at once.
        </p>
      );
    case 'org.policy':
      return <p>{d.requiredHd === null ? 'Stop requiring a Google Workspace domain.' : `Only Google accounts of ${str(d.requiredHd)} can use the organisation.`}</p>;
    default:
      return <p className="mono">{JSON.stringify(d)}</p>;
  }
}

/** D899: when a request labels change goes live (the notice mail's own terms and delay words, D894). */
export const labelsWait = (delayMs: number | null | undefined): string =>
  `Not at once. After you confirm, Journear emails your organisation’s security contacts. It goes live ${afterEmail(delayMs)} unless someone cancels it; Journear may block it if it would mislead users. Any owner can cancel it until then, on the Request labels tab or from the email.`;
export const labelsWaitReview = (delayMs: number | null | undefined): string =>
  `Not at once. After you confirm, Journear emails your organisation’s security contacts. Journear reviews it first: it goes live only after Journear allows it, at the earliest ${afterEmail(delayMs)}, unless someone cancels it. If Journear hasn’t allowed it within 7 days of that time, it lapses and nothing changes.`;

/** When the change takes effect once confirmed, in one line. */
function takesEffect(kind: string, d: Record<string, unknown>): string {
  if (kind === 'labels.set') return d.reviewRequired === true ? labelsWaitReview(d.delayMs as number | null) : labelsWait(d.delayMs as number | null);
  if (kind === 'labels.remove') return 'At once, when you confirm. Removing is final: to use labels again, propose new ones, which wait again.';
  if (kind === 'platform.key_add')
    return d.fourEyes === true
      ? 'Not at once. After you confirm, Journear emails your security contacts and owners. Another owner can confirm it; if nobody does, it starts working 24 hours after that email. Any owner can cancel it until then.'
      : 'Not at once. After you confirm, Journear emails your security contacts and owners. An owner can confirm it then (you too); if nobody does, it starts working 24 hours after that email. Any owner can cancel it until then.';
  if (kind === 'platform.key_accept') return 'It starts working once Journear has emailed your security contacts and owners about it, usually within a few minutes. Any owner can stop it at once afterwards.';
  if (kind === 'platform.key_confirm') return 'At once, when you confirm. Journear then emails your security contacts and owners, with a link that stops the key.';
  if (kind === 'origin.confirm') return 'At once: they start working as soon as you confirm. Journear then emails your security contacts and owners, with a link to remove each one that works for 7 days. Any owner can also remove them on the app’s Web addresses (origins) tab.';
  if (kind === 'origin.add') return `${worksWhen(d.waitMs as number | null | undefined)} ${OWNER_CAN_REMOVE}`;
  if (GUARDED.has(kind))
    return 'Not at once. After you confirm, it is announced by email to your organisation’s security contacts and takes effect after the security delay (up to 24 hours). Any owner can cancel it until then, from the app’s page or the email.';
  if (kind === 'member.invite') return 'The invite email goes out after every owner and your security contacts have been told. The link works once, for that address only.';
  if (kind === 'member.role' && d.role === 'owner') return 'They become an owner after 24 hours as a viewer; any owner can cancel that meanwhile.';
  if (kind === 'owner_action') return d.immediate === true || d.method === 'cancel_change' ? 'At once, when you confirm.' : 'Not at once. It waits a set period, during which any on-chain owner can cancel it; then any owner clicks Execute on the wallet settings page to make it take effect.';
  return 'At once, when you confirm.';
}

const OUTCOME_TEXT: Record<string, string> = {
  sub_mismatch: 'You confirmed with another Google account than the one signed in to the console. Nothing was changed.',
  session_ended: 'Your console session ended before the confirmation. Nothing was changed: sign in and start again.',
  step_up_expired: 'The confirmation took longer than 5 minutes. Nothing was changed: start again.',
  nonce_moved: 'These wallet settings changed meanwhile. Nothing was sent: start again.',
  not_owner: 'Your Google account isn’t an on-chain owner of these wallet settings (an account allowed to change them). Nothing was changed. The wallet settings page lists who can.',
  version_conflict: 'The app changed meanwhile. Nothing was changed: start again from the app’s page.',
};

/** D931: a confirmation's refusals after Google, in plain words (the server checks everything again then). */
const CONFIRM_OUTCOME: Record<string, string> = {
  not_owner: `${CONFIRM_WORDS.onlyOwner} Nothing was confirmed.`,
  not_pending: 'A web address here isn’t waiting any more (it was cancelled, or it already works). Nothing was confirmed: open the page again.',
  version_conflict: 'Something changed meanwhile (a web address was cancelled, or the key that asked for it stopped). Nothing was confirmed: open the page again.',
  conflict: 'The key that asked for these web addresses doesn’t work any more, or platform keys are off. Nothing was confirmed.',
  forbidden: 'You can’t confirm these web addresses now (your role changed, or Journear froze your organisation). Nothing was confirmed.',
};

/** D899: a request labels change's refusals after Google, in plain words. */
const LABELS_OUTCOME: Record<string, string> = {
  version_conflict: 'Your request labels changed meanwhile (another change, or Journear acted). Nothing was changed: go back, look again and propose it again.',
  env_mismatch: 'Request labels aren’t switched on here yet, so nothing was proposed.',
};

const APP_TAB: Record<string, string> = { 'origin.add': 'origins', 'origin.confirm': 'origins', 'policy.set': 'signing', 'raw_sign.on': 'signing', 'app.settings': 'sessions', 'app.resume': 'suspend' };
const TAB_LABEL: Record<string, string> = { origins: 'Web addresses (origins)', signing: 'Signing', suspend: 'Suspend', sessions: 'Login & sessions', email: 'Email login', labels: 'Request labels' };

/**
 * The server's `returnTo`, only as one of the console's own pages that start actions: an app's tab, a scope's page or
 * the members page. Anything else (another origin, `//host`, a path with `..`, an unknown page) is ignored, so the link
 * can never leave the console whatever the answer says (D711).
 */
const SAFE_RETURN = /^\/orgs\/[A-Za-z0-9_]{1,128}(?:\/apps\/[A-Za-z0-9_]{1,128}\/(origins|signing|suspend|sessions|email|labels)|\/scopes\/([A-Za-z0-9_]{1,128})|\/(members)|\/(platform-keys))$/u;

export function safeReturn(v: unknown): { to: string; label: string } | null {
  const m = typeof v === 'string' ? SAFE_RETURN.exec(v) : null;
  if (!m) return null;
  const label = m[1] ? `Back to ${TAB_LABEL[m[1]]}` : m[2] ? 'Back to wallet settings' : m[4] ? 'Back to platform keys' : 'Back to members';
  return { to: v as string, label };
}

/** Where "back" goes: the page that started the action (the server's `returnTo`); else, for an older answer, the kind's page when the member has one organisation (else the org list). */
function backTo(a: ActionAnswer, me: MeAnswer | undefined): { to: string; label: string } {
  const own = safeReturn(a.returnTo);
  if (own) return own;
  const only = me?.memberships.length === 1 ? me.memberships[0]!.orgId : undefined;
  if (!only) return { to: '/', label: 'Back to the console' };
  const d = a.decoded;
  if (typeof d.appId === 'string' && /^[A-Za-z0-9_]{1,128}$/u.test(d.appId)) return { to: `/orgs/${only}/apps/${d.appId}/${APP_TAB[a.kind] ?? ''}`.replace(/\/$/u, ''), label: `Back to ${typeof d.appName === 'string' ? d.appName : 'the app'}` };
  if (a.kind.startsWith('member.') || a.kind === 'org.policy') return { to: `/orgs/${only}/members`, label: 'Back to members' };
  if (a.kind === 'owner_action' && typeof d.scopeId === 'string' && /^[A-Za-z0-9_.-]{1,128}$/u.test(d.scopeId)) return { to: `/orgs/${only}/scopes/${d.scopeId}`, label: 'Back to wallet settings' };
  return { to: `/orgs/${only}`, label: 'Back to the console' };
}

export function ActionPage({ me }: { me?: MeAnswer | undefined }) {
  const { id } = useIds('id');
  const r = useApi<ActionAnswer>(apiPath`/api/actions/${id}`);
  const w = useWrite();
  const now = useNow(1_000);
  if (r.error)
    return (
      <>
        <PageHeader title="Confirm a change" back={{ to: '/', label: 'Back to the console' }} />
        <ErrorNote error={r.error} />
      </>
    );
  if (!r.data) return <Loading />;
  const a = r.data;
  const back = backTo(a, me);
  const lapsed = a.status === 'pending' && a.expiresAt <= now;
  // The confirmation works only while the session that started it lives: one that ends inside the 5 minutes is said.
  const sessionEnd = me?.sessionExpiresAt;
  const sessionFirst = a.status === 'pending' && !lapsed && sessionEnd !== undefined && sessionEnd > now && sessionEnd < a.expiresAt;
  const failedCode = a.outcome?.code ?? 'internal';
  return (
    <div className="action">
      <PageHeader title={TITLES[a.kind] ?? a.kind} back={back} description={a.status === 'pending' ? 'Check the change, then confirm it’s you with Google. Nothing happens until you do.' : undefined} />
      <Panel title="What will be applied">
        <Decoded kind={a.kind} d={a.decoded} />
      </Panel>
      {a.status === 'pending' && (
        <>
          <Panel title="When it takes effect">
            <p>{takesEffect(a.kind, a.decoded)}</p>
          </Panel>
          <Panel className="confirm-panel" title="Confirm it’s you">
            <p>
              Changes like this need a fresh Google sign-in, so a console session on its own can’t make them. You go to Google, choose {me ? <strong>{me.user.email}</strong> : 'the account you use for the console'}, and come straight back here with
              the result.
            </p>
            {lapsed ? (
              <Callout tone="warn">This confirmation expired. Nothing was changed: go back and start the change again.</Callout>
            ) : (
              <>
                <p className="muted">Confirm with a fresh Google sign-in (your console account). The confirmation is good for this change only, until {when(a.expiresAt)} ({relative(a.expiresAt, now)}).</p>
                {sessionFirst && (
                  <Callout tone="warn" title={`Your console session ends ${relative(sessionEnd, now)}, before this confirmation’s time is up`}>
                    <p>Confirm before then: a confirmation counts only with the session that started it. If the session ends first, nothing is changed; sign in again and start the change again.</p>
                  </Callout>
                )}
                <div className="form-actions">
                  <button type="button" className="jp-btn jp-btn-primary jp-btn-lg" disabled={w.busy} onClick={() => void w.run(() => confirmWithGoogle(a.id))}>
                    <IconShield /> Confirm with Google
                  </button>
                  <Link to={back.to} className="jp-btn jp-btn-ghost jp-btn-lg">
                    Not now
                  </Link>
                </div>
              </>
            )}
            <WriteNote error={w.error} />
          </Panel>
        </>
      )}
      {a.status === 'expired' && <Callout tone="warn">This confirmation expired. Nothing was changed: start again.</Callout>}
      {a.status === 'ok' && (
        <Callout tone="ok" role="status" className="app-name">
          {a.kind === 'origin.confirm' ? confirmedLine(typeof a.outcome?.confirmed === 'number' ? a.outcome.confirmed : Array.isArray(a.decoded.changes) ? a.decoded.changes.length : 0, str(a.decoded.appName)) : 'Done.'}
          {a.outcome?.nearTx ? ` NEAR transaction ${a.outcome.nearTx}.` : ''}
          {a.outcome?.noChange === true ? ' It was already so: nothing changed.' : ''}
          {a.kind === 'origin.add' && a.outcome?.noChange !== true ? ' Journear is emailing your organisation. The app’s page shows when it works.' : ''}
          {GUARDED.has(a.kind) && a.kind !== 'origin.add' && a.outcome?.noChange !== true ? ' It is now announced and takes effect after the security delay; you can follow it, or cancel it, on the app’s page.' : ''}
          {a.kind === 'labels.set' && a.outcome?.noChange !== true ? ` Proposed. Journear emails your security contacts; ${a.decoded.reviewRequired === true ? `it goes live only after Journear allows it, at the earliest ${afterEmail(a.decoded.delayMs as number | null)}` : `it goes live ${afterEmail(a.decoded.delayMs as number | null)} unless someone cancels it`}. You can follow it, or cancel it, on the Request labels tab.` : ''}
          {a.kind === 'labels.remove' ? ' Removed: your users see the plain approval window for these requests.' : ''}
          {a.kind === 'platform.key_add' ? ' Registered. Journear emails your security contacts and owners; it starts working when an owner confirms it after that email, or 24 hours after it.' : ''}
          {a.kind === 'platform.key_accept' ? ' Accepted. It starts working once Journear has emailed your security contacts and owners.' : ''}
          {a.kind === 'platform.key_confirm' ? ' Confirmed: the key works now.' : ''}
        </Callout>
      )}
      {a.status === 'failed' && (
        <Callout
          tone="danger"
          role="alert"
          title={
            <>
              {(a.kind.startsWith('labels.') ? LABELS_OUTCOME[failedCode] : a.kind === 'origin.confirm' ? CONFIRM_OUTCOME[failedCode] : undefined) ?? OUTCOME_TEXT[failedCode] ?? `${explain(failedCode, a.outcome?.message ?? '').text} Nothing was changed.`}
              {a.outcome?.message && !OUTCOME_TEXT[failedCode] && !(a.kind.startsWith('labels.') && LABELS_OUTCOME[failedCode]) && !(a.kind === 'origin.confirm' && CONFIRM_OUTCOME[failedCode]) && explain(failedCode, a.outcome.message).detail ? ` ${a.outcome.message}` : ''}
              {a.outcome?.code === 'rate_limited' && a.kind === 'owner_action' ? ' If this is urgent, send Journear security the action from this page.' : ''}
            </>
          }
        >
          <p className="support-code">
            Error code <code>{failedCode}</code> · action <code>{a.id}</code>
          </p>
        </Callout>
      )}
      {a.status !== 'pending' && (
        <p className="app-name">
          <Link to={back.to}>{back.label}</Link>
        </p>
      )}
    </div>
  );
}
