// The emailed cancel links (docs/batch-c-spec.md "Notice and cancel", "Invites and owner grants"): `/cancel/:changeId#t=`
// (a guarded change) and `/cancel-owner/:grantId#t=` (an owner grant). No session. The token is read from the fragment
// (which no server sees), dropped from the address bar at once, and sent only in a POST body after the person presses
// the button: a GET never cancels, so a mail scanner that opens the link changes nothing. The token is single use: the
// server answers a second confirm `not_pending`. The id's shape is checked before the page (CheckIds, route-ids.tsx).
import { useState } from 'react';
import { ApiError, postJson, apiPath } from '../api.ts';
import { useFragmentToken } from '../lib.tsx';
import { Callout } from '../ui.tsx';
import { AuthCard } from './SignIn.tsx';
import { IncompleteLink, useIds } from '../route-ids.tsx';

/** A link with no token, or (CheckIds, App.tsx) a malformed id: the page's own title and these words. */
export const CANCEL_INCOMPLETE = 'This link is incomplete. Open the whole link from the email, or contact Journear security.';
/** The pages' titles, also shown for a link whose id CheckIds refused. */
export const CANCEL_TITLES = { change: 'Cancel this change', owner: 'Cancel this new owner', key: 'Cancel this platform key', stopKey: 'Stop this platform key' } as const;

const MESSAGES: Record<string, string> = {
  not_pending: 'Nothing to cancel any more: it was already cancelled, or it has already taken effect. If it is in force and shouldn’t be, contact Journear security at once.',
  forbidden: 'This link isn’t valid. Use the exact link from the email, or contact Journear security.',
  rate_limited: 'Too many attempts from your network. Wait a minute and try again, or contact Journear security.',
};

function CancelPage({ what, explain, post, verb = 'Cancel', messages = MESSAGES }: { what: string; explain: string; post: (token: string) => Promise<unknown>; verb?: 'Cancel' | 'Stop'; messages?: Record<string, string> }) {
  const token = useFragmentToken('t');
  const [state, setState] = useState<'ready' | 'busy' | 'done' | { error: string; code: string }>('ready');
  if (token === undefined) return null;
  if (!token)
    return (
      <IncompleteLink title={`${verb} ${what}`}>{CANCEL_INCOMPLETE}</IncompleteLink>
    );
  return (
    <AuthCard title={`${verb} ${what}`}>
      {state === 'done' ? (
        <Callout tone="ok" role="status" title={verb === 'Stop' ? 'Stopped.' : 'Cancelled.'}>
          Journear and the organisation’s owners have a record of it.
        </Callout>
      ) : (
        <>
          <p className="lede">{explain}</p>
          <p>Press the button to {verb === 'Stop' ? 'stop' : 'cancel'} it. Nothing happens until you do.</p>
          <button
            type="button"
            className="jp-btn jp-btn-primary jp-btn-lg block"
            disabled={state === 'busy'}
            onClick={() => {
              setState('busy');
              post(token).then(
                () => setState('done'),
                (err: unknown) =>
                  setState(
                    err instanceof ApiError
                      ? { error: messages[err.code] ?? err.message, code: err.code }
                      : { error: 'The console could not be reached. Try again, or contact Journear security.', code: 'network' },
                  ),
              );
            }}
          >
            {verb} {what}
          </button>
          {typeof state === 'object' && (
            <Callout tone="danger" role="alert" title={state.error}>
              <p className="support-code">
                Error code <code>{state.code}</code>
              </p>
            </Callout>
          )}
        </>
      )}
    </AuthCard>
  );
}

export function CancelChange() {
  const { changeId } = useIds('changeId');
  // D894: a change to request labels has its own link (`lc_…`) and its own words.
  const labels = changeId.startsWith('lc_');
  return (
    <CancelPage
      what={labels ? 'this change to request labels' : 'this change'}
      explain={
        labels
          ? 'This cancels the change to your app’s request labels announced in the email (the words the approval window would show your users). It never takes effect. You don’t need to sign in.'
          : 'This cancels the app change announced in the email (a new web address, an auto-approve policy or raw signing). It never takes effect. You don’t need to sign in.'
      }
      post={(token) => postJson(apiPath`/api/cancel`, { changeId, token })}
    />
  );
}

export function CancelOwner() {
  const { grantId } = useIds('grantId');
  return (
    <CancelPage
      what="this new owner"
      explain="This stops the person named in the email from becoming an owner of the organisation. They stay a viewer. You don’t need to sign in."
      post={(token) => postJson(apiPath`/api/owner-grants/cancel`, { grantId, token })}
    />
  );
}

/** D918: a platform key's emailed links, `/cancel-platform-key/:keyId#t=` (a waiting key) and `/revoke-platform-key/:keyId#t=` (one an owner confirmed or accepted). */

export function CancelPlatformKey() {
  const { keyId } = useIds('keyId');
  return (
    <CancelPage
      what="this platform key"
      explain="This cancels the new platform key announced in the email, a key for your organisation’s backend. It never starts working. You don’t need to sign in."
      messages={{ ...MESSAGES, not_pending: 'Nothing to cancel any more: the key was already cancelled, or it already works. If it works and shouldn’t, stop it in the partner portal or from the email Journear sent when it was confirmed, or contact Journear security at once.' }}
      post={(token) => postJson(apiPath`/api/platform-keys/cancel`, { keyId, token })}
    />
  );
}

export function RevokePlatformKey() {
  const { keyId } = useIds('keyId');
  return (
    <CancelPage
      verb="Stop"
      what="this platform key"
      explain="This stops the platform key named in the email, a key for your organisation’s backend. It stops working at once and for good, and web addresses it asked for that are still waiting are cancelled with it. You don’t need to sign in."
      messages={{
        ...MESSAGES,
        conflict: 'This key has already stopped: nothing more to do.',
        forbidden: 'This link isn’t valid any more (it works for 7 days). An owner can stop the key in the partner portal, or contact Journear security.',
      }}
      post={(token) => postJson(apiPath`/api/platform-keys/revoke`, { keyId, token })}
    />
  );
}
