// An app's login and session settings (persistence, session length, idle timeout, the Google web client, email sharing,
// D411), as setting rows. An owner edits them in place: the save bar slides up at the first change, counts the changes
// and offers Discard, or Save, which sends only the changed ones through a fresh sign-in (`app.settings`) as before.
// The rows check the limits the console checks (1 h to the env's longest length, 23 h 50 min or, with the env's longer
// sessions on, 7 days less 10 minutes, D1008; idle 15 min up to the session length) when a field
// is left, and Save stays off while one is out of range. A viewer, or an owner of a frozen org, sees the values in force.
// D967: a new app's limits are both 23 h 50 min. The length shows with at most two decimals ("23.83", as the row's own
// limit says, never 23.833333333333332), a field left as shown (or typed back to the same number, "23.830") stands for
// the stored value exactly, and the form checks its fields itself (`noValidate`: the browser's own number check would
// hold every save back over "23.83", which is neither under the field's `max` after rounding nor on its 0.25 step).
// An idle timeout that was the session length and wasn't typed in follows a new length (both are sent), so a shorter
// length alone is never a dead end; an idle timeout longer than the length is flagged, with the number, as soon as
// either field is changed or left, not only once the idle field itself is left.
import { useState } from 'react';
import { Link } from 'react-router';
import { durationWords } from '@hana-id/console-core/duration-words';
import { sessionSpan, useStepUp, useTouched } from '../../lib.tsx';
import { type Choice, ChoiceCards, Panel, SaveBar, SettingRow, StepUpHint, ToggleRow, Why, WriteNote } from '../../ui.tsx';
import { isEmailOnly, useApp } from '../Apps.tsx';
import { SETTINGS_PAGE } from './ChainOwner.tsx';

const H = 3_600_000;
const MIN = 60_000;
const TTL_MIN = H;
/** The longest session length without the env's longer sessions, and what an API before D1008 means by leaving `sessionTtlMaxMs` out. */
const TTL_MAX_DEFAULT = 23 * H + 50 * MIN;
/** The longest with them on (D1008): 7 days less 10 minutes. */
const TTL_MAX_LONG = 7 * 24 * H - 10 * MIN;
const DAY = 24 * H;
const IDLE_MIN = 15 * MIN;
/** A length in hours as its field shows it: at most two decimals (23 h 50 min is "23.83", 7 days less 10 minutes "167.83"). */
const hoursShown = (ms: number): string => String(Math.round((ms / H) * 100) / 100);
/**
 * The session length row's own words for the env's limit (D1008: the API says it, `settings.sessionTtlMaxMs`). A limit
 * of a day or more reads in days and hours, its two largest units (`durationWords`: 7 days less 10 minutes is
 * "6 days 23 hours"), never as a number of hours (the Tech Lead, 2026-12-10).
 */
export const sessionLengthLimit = (maxMs: number): string => (maxMs === TTL_MAX_DEFAULT ? '1 hour to 23 hours 50 minutes.' : `1 hour to ${durationWords(maxMs)}.`);
/**
 * The field's error. A limit of a day or more is named in days and hours (the Tech Lead, 2026-12-10, D1008), with
 * the whole hours to type: "Enter 1 to 167 hours (6 days 23 hours)." The 23 h 50 min limit keeps its words.
 */
export const sessionLengthFieldError = (maxMs: number): string =>
  maxMs < DAY ? `Enter 1 to ${hoursShown(maxMs)} hours.` : `Enter 1 to ${Math.floor(maxMs / H)} hours (${durationWords(maxMs)}).`;
/** A length in minutes as the idle field shows it while it follows the session length. */
const minutesShown = (ms: number): string => String(Math.round((ms / MIN) * 100) / 100);

type IdentityEmail = 'off' | 'on_request' | 'at_login';

/** D411's `identity_email`: when Journear asks users to share their email with the app (the choices, in order). */
export const IDENTITY_EMAIL: readonly (readonly [IdentityEmail, string, string])[] = [
  ['off', 'Off', 'Users are never asked, and you never see their email. The default.'],
  ['on_request', 'When the app asks', 'Users are asked when your app calls requestEmailSharing().'],
  ['at_login', 'At first login', 'Users are asked once, the first time they sign in to this app.'],
];

export const identityEmailLabel = (v: unknown): string => IDENTITY_EMAIL.find(([k]) => k === v)?.[1] ?? 'Off';

const SHARE_CHOICES: readonly Choice<IdentityEmail>[] = IDENTITY_EMAIL.map(([value, title, detail]) => ({ value, title, detail }));

export function Sessions() {
  const ctl = useApp();
  const { app, owner, frozen, org } = ctl;
  const s = app.settings;
  const emailOnly = isEmailOnly(app);
  // D1008: the env's longest session length, as the API gives it (23 h 50 min from an API that doesn't).
  const TTL_MAX = s.sessionTtlMaxMs ?? TTL_MAX_DEFAULT;
  // An API before migration 0014's build omits the setting: it is off there.
  const shareNow: IdentityEmail = s.identityEmail ?? 'off';
  const step = useStepUp(org, { page: 'sessions', appId: app.id });
  const touched = useTouched<'hours' | 'idle'>();
  const saved = { persistence: s.persistence, hours: hoursShown(s.sessionTtlMs), idle: String(s.idleTtlMs / MIN), client: s.googleWebClientId ?? '', share: shareNow };
  const [persistence, setPersistence] = useState(saved.persistence);
  const [hours, setHours] = useState(saved.hours);
  const [idle, setIdle] = useState(saved.idle);
  const [client, setClient] = useState(saved.client);
  const [share, setShare] = useState<IdentityEmail>(saved.share);
  // A field left as it was shown is the stored value itself, not what its rounded text would give (23.83 h is 12 s
  // short of 23 h 50 min), and so is the same number typed again ("23.830"); "23.83" typed in is the limit the row
  // names, 23 h 50 min, so the idle timeout may be typed as its 1430 minutes beside it.
  const same = (typed: string, shown: string): boolean => typed.trim() !== '' && Number(typed) === Number(shown);
  const hoursKept = same(hours, saved.hours);
  const ttl = hoursKept ? s.sessionTtlMs : same(hours, hoursShown(TTL_MAX)) ? TTL_MAX : Math.round(Number(hours) * H);
  // A length left as stored is never out of range here, even one over the env's limit (set while the env's longer
  // sessions were on): the API checks the range only when the length itself changes, and serves it as the limit.
  const ttlBad = !Number.isFinite(ttl) || hours.trim() === '' || (!hoursKept && (ttl < TTL_MIN || ttl > TTL_MAX));
  // The idle timeout as the session length (a new app's): while its field isn't typed in, it follows the length.
  const idleFollows = idle === saved.idle && s.idleTtlMs === s.sessionTtlMs && !hoursKept && !ttlBad;
  const idleShown = idleFollows ? minutesShown(ttl) : idle;
  const idl = idleFollows ? ttl : same(idle, saved.idle) ? s.idleTtlMs : Math.round(Number(idle) * MIN);
  const idleOver = !ttlBad && Number.isFinite(idl) && idle.trim() !== '' && idl > ttl;
  const idleBad = !Number.isFinite(idl) || idle.trim() === '' || idl < IDLE_MIN || idleOver;
  // Longer than the length: said at once when either field was changed or left (Save is off, so something must show).
  const idleError = !idleBad
    ? undefined
    : idleOver
      ? touched.seen('idle') || touched.seen('hours') || !hoursKept || !same(idle, saved.idle)
        ? `Enter ${Math.floor(ttl / MIN)} minutes or less (the session length).`
        : undefined
      : touched.seen('idle')
        ? 'Enter at least 15 minutes.'
        : undefined;
  const params = () => {
    const out: Record<string, unknown> = { appId: app.id };
    if (persistence !== s.persistence) out.persistence = persistence;
    if (ttl !== s.sessionTtlMs) out.sessionTtlMs = ttl;
    if (idl !== s.idleTtlMs) out.idleTtlMs = idl;
    const c = client.trim() || null;
    if (c !== s.googleWebClientId) out.googleWebClientId = c;
    if (share !== shareNow) out.identityEmail = share;
    return out;
  };
  // What the save bar counts: every row that differs from the saved value (an out-of-range one included).
  const edited = [
    persistence !== saved.persistence,
    hours !== saved.hours && (ttlBad || ttl !== s.sessionTtlMs),
    (idle !== saved.idle || idleFollows) && (idleBad || idl !== s.idleTtlMs),
    (client.trim() || null) !== s.googleWebClientId,
    share !== shareNow,
  ].filter(Boolean).length;
  const discard = () => {
    setPersistence(saved.persistence);
    setHours(saved.hours);
    setIdle(saved.idle);
    setClient(saved.client);
    setShare(saved.share);
    touched.reset();
  };
  const scopeLine = (
    <p className="muted small">
      The {emailOnly ? '' : 'Google clients and '}on-chain owners of this app’s wallet settings are on the <Link to={`/orgs/${org}/scopes/${app.scopeId}`}>{SETTINGS_PAGE}</Link>.
    </p>
  );

  if (!owner || frozen)
    return (
      <div className="stack">
        <Panel title="Login & sessions" description="How long a user stays signed in to this app once they log in.">
          <dl className="facts">
            <dt>Session persistence</dt>
            <dd>{s.persistence === 'session' ? 'Kept across reloads' : 'None (log in on every load)'}</dd>
            <dt>Session length</dt>
            <dd>{sessionSpan(s.sessionTtlMs)}</dd>
            <dt>Idle timeout</dt>
            <dd>{sessionSpan(s.idleTtlMs)}</dd>
            {!emailOnly && (
              <>
                <dt>Google web client</dt>
                <dd className="mono small">{s.googleWebClientId ?? 'Journear’s shared client'}</dd>
              </>
            )}
            <dt>Email sharing</dt>
            <dd>{identityEmailLabel(shareNow)}</dd>
          </dl>
          {scopeLine}
          <Why>{!owner ? 'Only owners can change the session settings.' : 'Settings can’t be changed while Journear has frozen the organisation.'}</Why>
        </Panel>
      </div>
    );

  return (
    <form
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        touched.all();
        if (!ttlBad && !idleBad && edited > 0) void step.start('app.settings', params());
      }}
    >
      <Panel title="Login & sessions" description="How long a user stays signed in to this app once they log in. A change takes effect once you confirm it with Google.">
        <div className="setting-list">
          <ToggleRow
            title="Stay signed in across reloads"
            description="On: the wallet survives a reload or a new tab. Off: users log in on every page load."
            checked={persistence === 'session'}
            onChange={(on) => setPersistence(on ? 'session' : 'none')}
          />
          <SettingRow
            title="Session length"
            description={`How long a user stays signed in. ${sessionLengthLimit(TTL_MAX)}`}
            error={touched.seen('hours') && ttlBad ? sessionLengthFieldError(TTL_MAX) : undefined}
          >
            {(c) => (
              <>
                <input {...c} className="jp-input" type="number" inputMode="decimal" min="1" max={hoursShown(TTL_MAX)} step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} onBlur={touched.blur('hours')} />
                {/* The field stays in hours; a day or more is also said in days and hours, so nobody has to divide. */}
                <span className="unit">{!ttlBad && ttl >= DAY ? `hours (${durationWords(ttl)})` : 'hours'}</span>
              </>
            )}
          </SettingRow>
          <SettingRow
            title="Idle timeout"
            description="Sign users out after this long without use. 15 minutes up to the session length."
            error={idleError}
          >
            {(c) => (
              <>
                <input {...c} className="jp-input" type="number" inputMode="numeric" min="15" step="5" value={idleShown} onChange={(e) => setIdle(e.target.value)} onBlur={touched.blur('idle')} />
                <span className="unit">minutes</span>
              </>
            )}
          </SettingRow>
          {!emailOnly && (
            <SettingRow title="Google web client" optional description="Only when your wallet settings have several Google web clients: the one this app signs in with (partner guide, section 6). Empty: Journear’s shared client.">
              {(c) => <input {...c} className="jp-input mono wide" value={client} onChange={(e) => setClient(e.target.value)} placeholder="Journear’s shared client" />}
            </SettingRow>
          )}
          <div className="setting-block">
            <ChoiceCards
              legend="Email sharing"
              name="identity-email"
              value={share}
              options={SHARE_CHOICES}
              onChange={setShare}
              hint="Users see their address and choose Share email or Not now. You see it only once they share it, and they can stop sharing at any time."
            />
          </div>
        </div>
      </Panel>
      {scopeLine}
      <StepUpHint email={ctl.email} />
      <WriteNote error={step.error} />
      <SaveBar count={edited} onDiscard={discard} saveLabel="Review and confirm with Google" busy={step.busy} invalid={ttlBad || idleBad} note="Next you review the change, then confirm it with Google." />
    </form>
  );
}
