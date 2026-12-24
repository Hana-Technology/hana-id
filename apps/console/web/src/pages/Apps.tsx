// An org's apps (`GET /api/orgs/:org/apps`) and one app (`/apps/:app`, `GET /api/orgs/:org/apps/:app`): the app's
// header (name, environment, status, the copyable App ID and publishable key) over its sections, each its own route:
// the overview with the getting-started checklist, origins, keys, login and sessions, signing, branding and suspend
// (pages/app/*). Owners get the write controls (batch C10): what the spec marks "fresh sign-in" (origin adds, the
// policy, raw signing on, settings, resume) goes through an action reviewed on `/actions/:id` and confirmed with
// Google; the immediate ones (removing an origin, turning the policy or raw signing off, cancelling a pending change,
// suspending, keys, the name and the logo) are a second click. A frozen org shows only the cancels and the kill
// switches; where a control isn't offered, one line says why.
import { apiPath } from '../api.ts';
import type { AppDetail, AppSummary, MembersAnswer } from '@hana-id/console-core';
import { useEffect, useMemo } from 'react';
import { Link, NavLink, Outlet, useOutletContext } from 'react-router';
import { type OrgContext, useApi, useOrg } from '../lib.tsx';
import { Badge, CopyField, Empty, ErrorNote, Loading, PageHeader, Why } from '../ui.tsx';
import { isWaiting } from './app/Changes.tsx';
import { useIds } from '../route-ids.tsx';

const SUSPENDED = [
  [1, 'by Journear'],
  [2, 'with the organisation'],
  [4, 'by your organisation'],
] as const;

/**
 * The app's suspension in words, with who holds it (D930): Journear (bits 1 and 2), your organisation (an owner, bit 4)
 * or your organisation's backend through its platform key (bit 4 held by the platform: `partnerBitBy`).
 */
export function suspension(bits: number, partnerBitBy?: 'member' | 'platform'): string | null {
  const why = SUSPENDED.filter(([b]) => (bits & b) !== 0).map(([b, w]) => (b === 4 && partnerBitBy === 'platform' ? 'by your backend' : w));
  return why.length ? `Suspended ${why.join(', ')}` : null;
}

/** A platform key in words: its label from the org's keys when known, else its id (D930). */
export const keyWords = (id: string, labels: Record<string, string> | undefined): string => {
  const label = labels?.[id];
  return label ? `your platform key “${label}”` : `your platform key ${id}`;
};

/** The marker of an app the organisation's backend made with its platform key (D930). */
export function MadeByBackend({ title }: { title?: string | undefined }) {
  return (
    <Badge tone="info" title={title ?? 'Your organisation’s backend created this app with its platform key, and manages it.'}>
      Made by your backend
    </Badge>
  );
}

/** The app offers email and nothing else: its pages say nothing about Google for its users. */
export const isEmailOnly = (a: AppDetail): boolean => a.settings.loginMethods === 'email';

export const envLabel = (e: 'test' | 'live'): string => (e === 'live' ? 'Live' : 'Test');

/** The app's square: its logo, or its initial. */
export function AppTile({ name, logoUrl, size = 'md' }: { name: string; logoUrl?: string | undefined; size?: 'md' | 'lg' }) {
  if (logoUrl) return <img className={`app-tile app-tile-${size}`} src={logoUrl} alt="" width={size === 'lg' ? 48 : 36} height={size === 'lg' ? 48 : 36} />;
  return (
    <span className={`app-tile app-tile-${size} app-tile-initial`} aria-hidden="true">
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

function Status({ a }: { a: AppSummary & { partnerBitBy?: 'member' | 'platform' | undefined } }) {
  if (a.deleted) return <Badge tone="neutral">Deleted</Badge>;
  const s = suspension(a.suspendedBy, a.partnerBitBy);
  return s ? <Badge tone="danger">{s}</Badge> : <Badge tone="ok">Active</Badge>;
}

/** What a new organisation does first: Journear creates apps during the pilot, so the steps say what to send. */
function FirstApp() {
  return (
    <Empty title="No apps yet">
      <p>During the pilot, Journear creates your apps. Send Journear these three things and your app appears here with its publishable key:</p>
      <ol className="steps">
        <li>
          <strong>The app’s name</strong>, as your users will see it when they sign in.
        </li>
        <li>
          <strong>Every origin your app runs on</strong>, exactly (<code>https://app.example.com</code>, no path). For development on a test app, add <code>http://localhost:5173</code> (your port).
        </li>
        <li>
          <strong>Who owns it and who hears about changes</strong>: the Google account of each person who will own the organisation (up to 5; invite them under Members first), and a security contact’s email address for Journear’s security notices.
        </li>
      </ol>
      <p>Your testers should sign in with email for now.</p>
      <p className="muted">Then you install the SDK, create the client with your key and add a sign-in button. The app’s page walks you through it.</p>
    </Empty>
  );
}

export function AppsList() {
  const { org } = useIds('org');
  const apps = useApi<{ apps: AppSummary[] }>(apiPath`/api/orgs/${org}/apps`);
  return (
    <>
      <PageHeader title="Apps" description="Each app has its own origins, keys and settings. Apps that share wallet settings give each user the same wallet." />
      {apps.error && <ErrorNote error={apps.error} onRetry={apps.reload} />}
      {!apps.data && !apps.error && <Loading />}
      {apps.data && apps.data.apps.length === 0 && (
        <FirstApp />
      )}
      {apps.data && apps.data.apps.length > 0 && (
        <ul className="app-list">
          {apps.data.apps.map((a) => (
            <li key={a.id}>
              <Link to={`/orgs/${org}/apps/${a.id}`} className="app-row">
                <AppTile name={a.name} logoUrl={a.logoUrl} />
                <span className="app-row-main">
                  <span className="app-row-name">{a.name}</span>
                  <span className="app-row-id mono">{a.id}</span>
                </span>
                <span className="app-row-meta">
                  <Badge tone={a.environment === 'live' ? 'accent' : 'neutral'}>{envLabel(a.environment)}</Badge>
                  {a.createdByKind === 'platform' && <MadeByBackend />}
                  <Status a={a} />
                </span>
                <span className="app-row-num">
                  {a.activeOrigins} {a.activeOrigins === 1 ? 'web address' : 'web addresses'}
                </span>
                <span className="app-row-num">{a.pendingChanges > 0 ? <Badge tone="warn">{a.pendingChanges} waiting</Badge> : <span className="muted">No changes waiting</span>}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** What an app's sections know: the org context, the app, who may write, and member names for "requested by". */
export interface AppCtl extends OrgContext {
  app: AppDetail;
  owner: boolean;
  reload: () => void;
  /** A member's address by user id (for "requested by"), or undefined. */
  nameOf: (userId: string) => string | undefined;
  /** D930: the labels of the platform keys the app names (its creator, a change's proposer), by key id. */
  keyLabels: Record<string, string>;
  /**
   * Now on the server's clock (the reader's clock plus the offset the last app read measured): what is still waiting,
   * the timeline and the re-read are judged by it, so a reader's clock that runs fast or slow changes nothing (D701).
   */
  serverNow: () => number;
}

export const useApp = (): AppCtl => useOutletContext<AppCtl>();

const SECTIONS = [
  ['', 'Overview'],
  ['origins', 'Web addresses (origins)'],
  ['keys', 'Keys'],
  ['sessions', 'Login & sessions'],
  ['email', 'Email login'],
  ['signing', 'Signing'],
  ['labels', 'Request labels'],
  ['branding', 'Branding'],
  ['suspend', 'Suspend'],
] as const;

/** The next time after `now` that one of the app's waiting changes or origins takes effect, or null. */
export function nextEffectAt(a: AppDetail, now: number): number | null {
  const times = [...a.changes.filter((c) => c.status === 'pending').map((c) => c.activeFrom), ...a.origins.map((o) => o.activeFrom)].filter((t): t is number => typeof t === 'number' && t > now);
  return times.length ? Math.min(...times) : null;
}

/** setTimeout's longest wait (about 24.8 days); a later time is waited for in steps (the delays are at most 7 days). */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * While the page is open, one timer to `at` on the server's clock (the reader's plus `offsetMs`), then one re-read
 * (1 s after, so the server has passed it too). No polling: the re-read's answer sets the next time, if any. Back on a
 * hidden tab whose time has passed (a sleeping laptop's timers fire late), the re-read happens at once instead.
 */
export function useReloadAt(at: number | null, reload: () => void, offsetMs = 0): void {
  useEffect(() => {
    if (at === null) return;
    let fired = false;
    const fire = () => {
      if (fired) return;
      fired = true;
      reload();
    };
    const t = setTimeout(fire, Math.min(Math.max(at - (Date.now() + offsetMs), 0) + 1_000, MAX_TIMEOUT_MS));
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() + offsetMs >= at) fire();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [at, reload, offsetMs]);
}

/** `useReloadAt` the next time something of the app takes effect (`nextEffectAt`), on the server's clock (D701). */
export function useReloadAtNextEffect(a: AppDetail | undefined, reload: () => void, offsetMs = 0): void {
  useReloadAt(a ? nextEffectAt(a, Date.now() + offsetMs) : null, reload, offsetMs);
}

/** The re-reads while a web address's email goes out: every 3 s for the first minute, then every 30 s, for 15 minutes. */
const SENDING = { fastMs: 3_000, fastForMs: 60_000, slowMs: 30_000, forMs: 15 * 60_000 };

/**
 * How long until the app is read again because a web address a member added still waits for its email (it may work as
 * soon as that is sent, which no known time tells), or null: none does, or the newest has waited too long.
 */
export function sendingReadIn(a: AppDetail, now: number): number | null {
  const at = a.changes.filter((c) => c.kind === 'origin_add' && c.proposedByKind === 'member' && c.status === 'pending' && c.notifiedAt === undefined).map((c) => c.proposedAt);
  if (at.length === 0) return null;
  const age = now - Math.max(...at);
  return age >= SENDING.forMs ? null : age < SENDING.fastForMs ? SENDING.fastMs : SENDING.slowMs;
}

/** Re-reads the app by `sendingReadIn` while the page is visible, so "Sending the email…" turns to "Working now" by itself. */
export function useRefreshWhileSending(a: AppDetail | undefined, refresh: () => void, offsetMs = 0): void {
  useEffect(() => {
    if (!a) return;
    const wait = sendingReadIn(a, Date.now() + offsetMs);
    if (wait === null) return;
    // One timer for as long as this answer stands: a read that fails leaves it running.
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, wait);
    return () => clearInterval(t);
  }, [a, refresh, offsetMs]);
}

/** The server's clock minus the reader's, from an app read's `now` (taken when the answer arrives); 0 without one. */
export function clockOffset(serverNow: unknown, readerNow: number): number {
  return typeof serverNow === 'number' && Number.isFinite(serverNow) ? serverNow - readerNow : 0;
}

export function AppLayout() {
  const { org, app } = useIds('org', 'app');
  const ctx = useOrg();
  const r = useApi<{ app: AppDetail; now?: number; keyLabels?: Record<string, string> }>(apiPath`/api/orgs/${org}/apps/${app}`);
  const m = useApi<MembersAnswer>(apiPath`/api/orgs/${org}/members`);
  // Measured once per answer: the answer's server time against the reader's clock as it arrives.
  const offset = useMemo(() => clockOffset(r.data?.now, Date.now()), [r.data]);
  useReloadAtNextEffect(r.data?.app, r.reload, offset);
  useRefreshWhileSending(r.data?.app, r.refresh, offset);
  const back = { to: `/orgs/${org}`, label: 'Apps' };
  if (r.error)
    return (
      <>
        <PageHeader title="App" back={back} />
        <ErrorNote error={r.error} onRetry={r.reload} />
      </>
    );
  if (!r.data) return <Loading />;
  const a = r.data.app;
  const ctl: AppCtl = {
    ...ctx,
    app: a,
    owner: ctx?.role === 'owner' && !a.deleted,
    reload: r.reload,
    nameOf: (id) => m.data?.members.find((x) => x.userId === id)?.email,
    keyLabels: r.data.keyLabels ?? {},
    serverNow: () => Date.now() + offset,
  };
  const base = `/orgs/${org}/apps/${a.id}`;
  const key = a.keys.filter((k) => k.revokedAt === undefined).sort((x, y) => y.createdAt - x.createdAt)[0];
  const waiting = a.changes.filter((c) => isWaiting(c, ctl.serverNow()));
  return (
    <>
      <PageHeader
        back={back}
        title={
          <span className="app-title">
            <AppTile name={a.name} logoUrl={a.logoUrl} size="lg" />
            <span className="app-name">{a.name}</span>
          </span>
        }
        actions={
          <span className="badges">
            <Badge tone={a.environment === 'live' ? 'accent' : 'neutral'} title={a.environment === 'live' ? 'Live: mainnet chains allowed' : 'Test: test networks only'}>
              {envLabel(a.environment)}
            </Badge>
            {a.createdByKind === 'platform' && <MadeByBackend title={a.createdByKey ? `Created by ${keyWords(a.createdByKey, ctl.keyLabels)}` : undefined} />}
            <Status a={a} />
          </span>
        }
      >
        <div className="id-row">
          <CopyField label="App ID" value={a.id} />
          {key ? <CopyField label="Publishable key" value={key.key} /> : <Why>This app has no active publishable key: {ctl.owner && !ctl.frozen ? 'create one under Keys.' : 'an owner can create one under Keys.'}</Why>}
        </div>
      </PageHeader>
      {a.deleted && <Why>This app was deleted. Its setup stays readable; nothing can be changed.</Why>}
      {!a.deleted && ctx?.role !== 'owner' && <Why>You’re a viewer: you can see this app’s setup, and only owners can change it.</Why>}
      <nav className="tabs jp-tabs" aria-label="App sections">
        {SECTIONS.map(([path, label]) => (
          <NavLink key={path} className="jp-tab" to={path ? `${base}/${path}` : base} end={!path}>
            {label}
            {path === 'origins' && waiting.some((c) => c.kind === 'origin_add') && <span className="tab-dot" aria-label="(changes waiting)" />}
            {path === 'signing' && waiting.some((c) => c.kind !== 'origin_add') && <span className="tab-dot" aria-label="(changes waiting)" />}
          </NavLink>
        ))}
      </nav>
      <Outlet context={ctl} />
    </>
  );
}
