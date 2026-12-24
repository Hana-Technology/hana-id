// The partner SPA's UX behaviours (the console redesign), in happy-dom with the console's API answered at `fetch`:
// errors in plain words with the code for support; tokens read once from the fragment even under StrictMode's double
// effect; copy buttons; the in-page confirm (detail, Escape); controls the console would refuse replaced by one line
// saying why (5 keys, the last owner, a disabled member, 10 invites, bad session values, a logo of the wrong type or
// size, a pending policy, a test app's raw signing); the empty org's first steps; the app overview's checklist and the
// guarded-change timeline with Cancel; the action page's back link, timing and expiry; the org switcher; the audit's
// words; an unknown page; a direct link to an app's tab, with or without a slash at the end; the router's transitions
// setting (D948).
import { StrictMode, useContext } from 'react';
import { UNSAFE_NavigationContext } from 'react-router';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { ACTOR_KINDS, AUDIT_LOG_ACTOR_KINDS, type AppDetail, type GuardedChange, PROPOSER_KINDS, type PartnerAuditEntry } from '@hana-id/console-core';
import { ConsoleRouter } from '../src/router.tsx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, nav, resetSession } from '../src/api.ts';
import { App } from '../src/App.tsx';
import { explain } from '../src/messages.ts';
import { entryLabel } from '@hana-id/console-core/audit-words';
import { actionLabel, detail, detailFields, detailValue, who } from '../src/pages/Audit.tsx';
import { duration, sessionSpan, when } from '../src/lib.tsx';
import { logoProblem } from '../src/pages/app/Branding.tsx';
import { clientSnippet } from '../src/pages/app/Overview.tsx';
import { clockOffset, nextEffectAt, sendingReadIn, useReloadAtNextEffect } from '../src/pages/Apps.tsx';
import { ErrorNote, proposer } from '../src/ui.tsx';

type Answer = { status?: number; body: unknown };
let routes: Record<string, Answer | ((init?: RequestInit) => Answer)>;
let calls: { url: string; init?: RequestInit }[];

beforeEach(() => {
  resetSession();
  routes = {};
  calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input).replace(/^https?:\/\/[^/]+/u, '');
    calls.push({ url, ...(init ? { init } : {}) });
    const r = routes[url];
    const a = typeof r === 'function' ? r(init) : (r ?? { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } });
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function at(url: string, strict = false) {
  window.history.replaceState(null, '', url);
  const tree = (
    <ConsoleRouter>
      <App />
    </ConsoleRouter>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

const H = 3_600_000;
const ME = { user: { id: 'usr_a', email: 'me@partner.example' }, memberships: [{ orgId: 'org_a', orgName: 'Acme', status: 'active', role: 'owner' }], features: { users: false } };
const key = (id: string, extra: Record<string, unknown> = {}) => ({ id, prefix: 'pk_live_', key: `pk_live_${id}`, createdBy: 'hana', createdAt: 0, ...extra });
const APP = {
  id: 'app_1', name: 'Wallet', scopeId: 's1', environment: 'live', suspendedBy: 0, deleted: false, activeOrigins: 1, pendingChanges: 0, createdAt: 0, orgId: 'org_a', originsVersion: 3, settingsVersion: 5,
  origins: [{ origin: 'https://app.partner.example', display: 'https://app.partner.example', idn: false, activeFrom: 0 }],
  settings: { persistence: 'session', sessionTtlMs: 12 * H, idleTtlMs: 2 * H, googleWebClientId: null, rawSign: 'off', policy: null },
  changes: [] as unknown[],
  keys: [key('k1')],
};
function signedIn(app: Record<string, unknown> = {}, role = 'owner', status = 'active') {
  routes['/api/me'] = { body: ME };
  routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status }, role } };
  routes['/api/orgs/org_a/apps/app_1'] = { body: { app: { ...APP, ...app } } };
  // The signed-in member is an on-chain owner of the app's scope (the add and propose forms need one).
  routes['/api/orgs/org_a/scopes/s1'] = { body: { scope: { id: 's1', actionNonce: 1, allowShared: true, clients: [], owners: [{ kind: 'member', userId: 'usr_a', email: 'me@partner.example', orgOwner: true }], pending: [] }, drift: { hasDrift: false, missingOnChain: [], notOrgOwners: [], unknownOnChain: 0 }, youAreOnChainOwner: true } };
}
const posted = (url: string) => calls.some((c) => c.url === url && c.init?.method === 'POST');
const bodyOf = (url: string) => JSON.parse(String(calls.find((c) => c.url === url && c.init?.method === 'POST')!.init!.body)) as Record<string, unknown>;

describe('errors in plain words', () => {
  it('maps a code to what happened and what to do; keeps a detail the code doesn’t say; drops one that only repeats it', () => {
    expect(explain('version_conflict', 'version_conflict', 409)).toEqual({ text: expect.stringContaining('Reload the page'), detail: undefined });
    expect(explain('rate_limited', 'Too many requests; try again in a minute', 429).detail).toBeUndefined();
    expect(explain('origin_refused', 'http://localhost:5173: loopback is refused for live apps', 400)).toEqual({ text: 'Journear can’t accept that origin.', detail: 'http://localhost:5173: loopback is refused for live apps' });
    expect(explain('key_limit', 'At most 5 unrevoked keys per app: revoke one first').text).toContain('at most 5 active keys');
    // A code the SPA doesn't know: the console's own message is the text.
    expect(explain('some_new_code', 'The console’s own words').text).toBe('The console’s own words');
    expect(explain('not_found', 'Not found', 404).text).toBe('Not found, or you aren’t a member of it.');
  });

  it('shows the code and HTTP status small, for support', () => {
    render(<ErrorNote error={new ApiError(409, 'version_conflict', 'version_conflict')} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('This changed while you were looking at it');
    expect(within(alert).getByText('version_conflict').tagName).toBe('CODE');
    expect(alert.textContent).toContain('HTTP 409');
    expect(alert.textContent?.match(/version_conflict/gu)).toHaveLength(1);
  });

  it('a failed write on a page is explained in place (an origin the console refuses)', async () => {
    signedIn();
    routes['/api/orgs/org_a/actions'] = { status: 400, body: { error: { code: 'origin_refused', message: 'https://localhost.partner.example: loopback names are refused for live apps' } } };
    at('/orgs/org_a/apps/app_1/origins');
    fireEvent.change(await screen.findByLabelText(/Web addresses to add/u), { target: { value: 'https://localhost.partner.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review and confirm with Google' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Journear can’t accept that origin.');
    expect(alert.textContent).toContain('loopback names are refused');
    expect(alert.textContent).toContain('origin_refused');
    expect(window.location.pathname).toBe('/orgs/org_a/apps/app_1/origins');
  });

  it('invalid policy JSON is caught before sending, with where to look', async () => {
    signedIn();
    at('/orgs/org_a/apps/app_1/signing');
    fireEvent.change(await screen.findByLabelText(/Policy \(JSON/u), { target: { value: '{"v": 1,' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check and preview' }));
    expect((await screen.findByRole('alert')).textContent).toContain('missing comma, quote or bracket');
    expect(calls.some((c) => c.url.endsWith('/policy/check'))).toBe(false);
  });

  it('a page that fails to load offers Try again, which loads it again', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    let n = 0;
    routes['/api/orgs/org_a/apps'] = () => (n++ === 0 ? { status: 503, body: { error: { code: 'near_unavailable', message: 'NEAR RPC is unavailable: try again' } } } : { body: { apps: [] } });
    at('/orgs/org_a');
    expect((await screen.findByRole('alert')).textContent).toContain('The NEAR network couldn’t be read');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No apps yet')).toBeTruthy();
  });
});

describe('fragment tokens under StrictMode', () => {
  it('/invite#t= keeps its token through the development double effect, and still clears the address bar', async () => {
    const assign = vi.spyOn(nav, 'assign').mockImplementation(() => {});
    routes['/api/auth/start'] = { body: { startUrl: 'https://console-auth.test/start?f=abc' } };
    const token = 'S'.repeat(43);
    at(`/invite#t=${token}`, true);
    fireEvent.click(await screen.findByRole('button', { name: /accept/iu }));
    expect(window.location.hash).toBe('');
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(JSON.parse(String(calls.find((c) => c.url === '/api/auth/start')!.init!.body))).toEqual({ purpose: 'login', invite: token });
  });

  it('/cancel/:id#t= too', async () => {
    routes['/api/cancel'] = { body: {} };
    at(`/cancel/gc_1#t=${'C'.repeat(43)}`, true);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel this change' }));
    await screen.findByRole('status');
    expect(bodyOf('/api/cancel')).toEqual({ changeId: 'gc_1', token: 'C'.repeat(43) });
  });
});

describe('copy buttons', () => {
  it('copies the publishable key and says so; without clipboard access, asks to select it', async () => {
    signedIn();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    at('/orgs/org_a/apps/app_1');
    fireEvent.click(await screen.findByRole('button', { name: 'Copy Publishable key' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('pk_live_k1'));
    expect(await screen.findByText('Copied')).toBeTruthy();
    writeText.mockRejectedValueOnce(new Error('denied'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy App ID' }));
    expect(await screen.findByText('Select and copy')).toBeTruthy();
    expect(calls.every((c) => c.init?.method !== 'POST')).toBe(true);
  });
});

describe('the in-page confirm', () => {
  it('says what the action does; Escape backs out and nothing is sent', async () => {
    signedIn();
    at('/orgs/org_a/apps/app_1/origins');
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(screen.getByText(/users signed in on https:\/\/app\.partner\.example are signed out/u)).toBeTruthy();
    const yes = screen.getByRole('button', { name: 'Remove now' });
    expect(document.activeElement).toBe(yes);
    fireEvent.keyDown(yes, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Remove now' })).toBeNull();
    expect(calls.some((c) => c.url.endsWith('/origins/remove'))).toBe(false);
  });
});

describe('no control that can’t work: one line says why', () => {
  it('five active keys: Create is disabled with the reason', async () => {
    signedIn({ keys: ['a', 'b', 'c', 'd', 'e'].map((k) => key(k)) });
    at('/orgs/org_a/apps/app_1/keys');
    expect(await screen.findByRole('button', { name: 'Create a key' })).toHaveProperty('disabled', true);
    expect(screen.getByText(/at most 5 active keys/u)).toBeTruthy();
  });

  it('a retiring key shows when it stops working, apart from the active ones', async () => {
    signedIn({ keys: [key('new'), key('old', { revokedAt: Date.now() + 5 * H })] });
    at('/orgs/org_a/apps/app_1/keys');
    expect(await screen.findByText('Retiring')).toBeTruthy();
    expect(screen.getByText(/Stops working .* \(in 4 h 59 min\)/u)).toBeTruthy();
  });

  it('members: the last owner can’t be demoted or removed, a disabled member isn’t promoted, 10 invites stop the form', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    const inv = (i: number) => ({ id: `inv_${i}`, email: `p${i}@partner.example`, role: 'viewer', createdByKind: 'hana', createdBy: 'hana', notified: true, createdAt: 0, expiresAt: 1 });
    routes['/api/orgs/org_a/members'] = {
      body: {
        members: [
          { userId: 'usr_a', email: 'me@partner.example', role: 'owner', roleSince: 0, addedBy: 'hana', addedAt: 0, disabled: false },
          { userId: 'usr_d', email: 'off@partner.example', role: 'viewer', roleSince: 0, addedBy: 'hana', addedAt: 0, disabled: true },
        ],
        invites: Array.from({ length: 10 }, (_, i) => inv(i)),
        grants: [],
      },
    };
    at('/orgs/org_a/members');
    await screen.findByText('off@partner.example');
    const me = screen.getAllByRole('row').find((r) => r.textContent?.includes('me@partner.example'))!;
    expect(within(me).queryByRole('button')).toBeNull();
    expect(within(me).getByText(/The last owner/u)).toBeTruthy();
    const off = screen.getByText('off@partner.example').closest('tr')!;
    expect(within(off).queryByRole('button', { name: 'Make owner' })).toBeNull();
    expect(within(off).getByText('Disabled by Journear')).toBeTruthy();
    expect(screen.queryByPlaceholderText('name@company.com')).toBeNull();
    expect(screen.getByText(/10 open invites, the most it can have/u)).toBeTruthy();
  });

  it('members: at 20 owners, those on their way included, nobody is offered as one more, and the form says what to do', async () => {
    const person = (i: number, role: 'owner' | 'viewer', disabled = false) => ({ userId: `usr_${role}${i}`, email: `${role}${i}@partner.example`, role, roleSince: 0, addedBy: 'hana', addedAt: 0, disabled });
    const page = (owners: number) => ({
      body: {
        // A disabled owner counts; so do a waiting grant and an open owner invite, but not a grant whose invite ended.
        members: [...Array.from({ length: owners }, (_, i) => person(i, 'owner', i === 1)), person(1, 'viewer'), { ...person(2, 'viewer'), pendingOwnerFrom: Date.now() + H }],
        invites: [{ id: 'inv_open', email: 'soon@partner.example', role: 'owner', createdByKind: 'hana', createdBy: 'hana', notified: true, createdAt: 0, expiresAt: 1 }],
        grants: [
          { id: 'og_1', orgId: 'org_a', userId: 'usr_viewer2', grantedByKind: 'hana', createdAt: 0 },
          { id: 'og_2', orgId: 'org_a', inviteId: 'inv_open', grantedByKind: 'hana', createdAt: 0 },
          { id: 'og_3', orgId: 'org_a', inviteId: 'inv_ended', grantedByKind: 'hana', createdAt: 0 },
        ],
      },
    });
    const LIMIT = 'An organisation can have up to 20 owners. Remove one first, or add this person as a viewer.';
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    routes['/api/orgs/org_a/members'] = page(17);
    at('/orgs/org_a/members');
    // 19: one more fits.
    expect(await screen.findByRole('button', { name: 'Make owner' })).toBeTruthy();
    expect(screen.queryByText(LIMIT)).toBeNull();
    cleanup();
    routes['/api/orgs/org_a/members'] = page(18);
    at('/orgs/org_a/members');
    await screen.findByText('viewer1@partner.example');
    expect(screen.queryByRole('button', { name: 'Make owner' })).toBeNull();
    expect(screen.getAllByText(LIMIT)).toHaveLength(1);
    fireEvent.change(screen.getByPlaceholderText('name@company.com'), { target: { value: 'new@partner.example' } });
    const send = screen.getByRole('button', { name: 'Review and confirm with Google' });
    // A viewer can still be invited.
    expect(send).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByRole('radio', { name: /^Owner/u }));
    expect(send).toHaveProperty('disabled', true);
    expect(screen.getAllByText(LIMIT)).toHaveLength(2);
    expect(explain('owner_limit', LIMIT)).toEqual({ text: LIMIT, detail: undefined });
  });

  it('session settings: values outside the limits are flagged on blur and not sent; a valid change sends only what changed', async () => {
    signedIn();
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_ssssssssssss', kind: 'app.settings', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/sessions');
    const length = await screen.findByLabelText(/^Session length/u);
    // Nothing changed: no save bar, so nothing to send.
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    fireEvent.change(length, { target: { value: '30' } });
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    const button = within(bar).getByRole('button', { name: 'Review and confirm with Google' });
    expect(button).toHaveProperty('disabled', true);
    expect(length.getAttribute('aria-invalid')).toBeNull();
    fireEvent.blur(length);
    expect(length.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter 1 to 23.83 hours.')).toBeTruthy();
    fireEvent.change(length, { target: { value: '8' } });
    expect(length.getAttribute('aria-invalid')).toBeNull();
    const idle = screen.getByLabelText(/^Idle timeout/u);
    fireEvent.change(idle, { target: { value: '600' } });
    // Longer than the length: said at once, with the number, before the field is left.
    expect(idle.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter 480 minutes or less (the session length).')).toBeTruthy();
    fireEvent.blur(idle);
    expect(idle.getAttribute('aria-invalid')).toBe('true');
    expect(button).toHaveProperty('disabled', true);
    // Under the smallest: said once the field is left, as before.
    fireEvent.change(idle, { target: { value: '10' } });
    expect(screen.getByText('Enter at least 15 minutes.')).toBeTruthy();
    fireEvent.change(idle, { target: { value: '45' } });
    expect(within(bar).getByText('2 unsaved changes')).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_ssssssssssss'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'app.settings', params: { appId: 'app_1', sessionTtlMs: 8 * H, idleTtlMs: 45 * 60_000 }, returnTo: { page: 'sessions', appId: 'app_1' } });
  });

  it('D967: an app on the default limits (23 h 50 min for both) shows them as 23.83 hours and 1430 minutes, and another setting saves without touching them; a length typed again is sent as typed', async () => {
    const DAY = 23 * H + 50 * 60_000;
    signedIn({ settings: { ...APP.settings, sessionTtlMs: DAY, idleTtlMs: DAY } });
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_ssssssssssss', kind: 'app.settings', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/sessions');
    const length = (await screen.findByLabelText(/^Session length/u)) as HTMLInputElement;
    const idle = screen.getByLabelText(/^Idle timeout/u) as HTMLInputElement;
    // Not 23.833333333333332: the length as the page's own limit names it.
    expect(length.value).toBe('23.83');
    expect(idle.value).toBe('1430');
    expect(screen.getByText('How long a user stays signed in. 1 hour to 23 hours 50 minutes.')).toBeTruthy();
    expect(screen.getByText('Sign users out after this long without use. 15 minutes up to the session length.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    // The page checks the fields itself: the browser's own number check must not hold the form back over the shown length.
    expect(length.closest('form')!.noValidate).toBe(true);
    // One other change: only that is sent, and the limits stay exactly as stored (not 23.83 h, which is 12 s short).
    fireEvent.click(screen.getByRole('switch', { name: /Stay signed in across reloads/u }));
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(within(bar).getByText('1 unsaved change')).toBeTruthy();
    const button = within(bar).getByRole('button', { name: 'Review and confirm with Google' });
    expect(button).toHaveProperty('disabled', false);
    fireEvent.click(button);
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_ssssssssssss'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'app.settings', params: { appId: 'app_1', persistence: 'none' }, returnTo: { page: 'sessions', appId: 'app_1' } });
  });

  it('D967: on the default limits, a shorter idle timeout is one change; the length typed back to 23.83 is no change; a length over the limit is still flagged', async () => {
    const DAY = 23 * H + 50 * 60_000;
    signedIn({ settings: { ...APP.settings, sessionTtlMs: DAY, idleTtlMs: DAY } });
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_ssssssssssss', kind: 'app.settings', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/sessions');
    const length = await screen.findByLabelText(/^Session length/u);
    const idle = screen.getByLabelText(/^Idle timeout/u);
    fireEvent.change(length, { target: { value: '24' } });
    fireEvent.blur(length);
    expect(length.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter 1 to 23.83 hours.')).toBeTruthy();
    fireEvent.change(length, { target: { value: '23.83' } });
    expect(length.getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    // The idle timeout may equal the length shown (1430 min), and not exceed it.
    fireEvent.change(idle, { target: { value: '1431' } });
    fireEvent.blur(idle);
    expect(idle.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(idle, { target: { value: '120' } });
    expect(idle.getAttribute('aria-invalid')).toBeNull();
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(within(bar).getByText('1 unsaved change')).toBeTruthy();
    fireEvent.click(within(bar).getByRole('button', { name: 'Review and confirm with Google' }));
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_ssssssssssss'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'app.settings', params: { appId: 'app_1', idleTtlMs: 120 * 60_000 }, returnTo: { page: 'sessions', appId: 'app_1' } });
  });

  it('D1008: where the API says the env takes sessions of up to 7 days less 10 minutes, the row names that limit in days and hours, takes 167.83 hours as exactly it, says a day or more in days beside the field, and flags more', async () => {
    const WEEK = 7 * 24 * H - 10 * 60_000;
    signedIn({ settings: { ...APP.settings, sessionTtlMaxMs: WEEK } });
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_ssssssssssss', kind: 'app.settings', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/sessions');
    const length = (await screen.findByLabelText(/^Session length/u)) as HTMLInputElement;
    // The limit in days and hours, never as a number of hours (the Tech Lead, 2026-12-10).
    expect(screen.getByText('How long a user stays signed in. 1 hour to 6 days 23 hours.')).toBeTruthy();
    expect(screen.queryByText(/167\.83 hours/u)).toBeNull();
    expect(length.max).toBe('167.83');
    // The field is in hours: under a day the unit is the word alone; a day or more is also said in days and hours.
    const unit = (): string => length.parentElement!.querySelector('.unit')!.textContent!;
    expect(unit()).toBe('hours');
    // Over 23 h 50 min is fine here; over the env's limit is flagged with the limit's own number.
    fireEvent.change(length, { target: { value: '48' } });
    fireEvent.blur(length);
    expect(length.getAttribute('aria-invalid')).toBeNull();
    expect(unit()).toBe('hours (2 days)');
    fireEvent.change(length, { target: { value: '100' } });
    expect(unit()).toBe('hours (4 days 4 hours)');
    fireEvent.change(length, { target: { value: '23' } });
    expect(unit()).toBe('hours');
    fireEvent.change(length, { target: { value: '168' } });
    expect(length.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter 1 to 167 hours (6 days 23 hours).')).toBeTruthy();
    expect(unit()).toBe('hours');
    fireEvent.change(length, { target: { value: '167.83' } });
    expect(length.getAttribute('aria-invalid')).toBeNull();
    expect(unit()).toBe('hours (6 days 23 hours)');
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Review and confirm with Google' }));
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_ssssssssssss'));
    // Exactly 7 days less 10 minutes, not 167.83 hours' 604,188,000 ms; the idle timeout (2 h, typed by nobody) stays.
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'app.settings', params: { appId: 'app_1', sessionTtlMs: WEEK }, returnTo: { page: 'sessions', appId: 'app_1' } });
  });

  it('D1008: an API that names the default limit, or none, keeps the row as it was; a stored length over the limit (the env’s longer sessions turned off again) does not hold other settings back', async () => {
    const DAY = 23 * H + 50 * 60_000;
    const WEEK = 7 * 24 * H - 10 * 60_000;
    signedIn({ settings: { ...APP.settings, sessionTtlMs: WEEK, idleTtlMs: 2 * H, sessionTtlMaxMs: DAY } });
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_ssssssssssss', kind: 'app.settings', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/sessions');
    const length = (await screen.findByLabelText(/^Session length/u)) as HTMLInputElement;
    const idle = screen.getByLabelText(/^Idle timeout/u);
    expect(screen.getByText('How long a user stays signed in. 1 hour to 23 hours 50 minutes.')).toBeTruthy();
    expect(length.value).toBe('167.83');
    // The stored length, left as shown, is not flagged; another setting saves alone.
    fireEvent.blur(length);
    expect(length.getAttribute('aria-invalid')).toBeNull();
    fireEvent.change(idle, { target: { value: '60' } });
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(within(bar).getByText('1 unsaved change')).toBeTruthy();
    // A new length must be inside the limit in force.
    fireEvent.change(length, { target: { value: '100' } });
    fireEvent.blur(length);
    expect(length.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter 1 to 23.83 hours.')).toBeTruthy();
    fireEvent.change(length, { target: { value: '167.83' } });
    expect(length.getAttribute('aria-invalid')).toBeNull();
    fireEvent.click(within(bar).getByRole('button', { name: 'Review and confirm with Google' }));
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_ssssssssssss'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'app.settings', params: { appId: 'app_1', idleTtlMs: 60 * 60_000 }, returnTo: { page: 'sessions', appId: 'app_1' } });
  });

  it('D967: an app on shorter limits goes back to the defaults by typing 23.83 hours and 1430 minutes: both are accepted and saved as 23 h 50 min exactly', async () => {
    const DAY = 23 * H + 50 * 60_000;
    signedIn();
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_ssssssssssss', kind: 'app.settings', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/sessions');
    const length = (await screen.findByLabelText(/^Session length/u)) as HTMLInputElement;
    const idle = screen.getByLabelText(/^Idle timeout/u) as HTMLInputElement;
    expect([length.value, idle.value]).toEqual(['12', '120']);
    fireEvent.change(length, { target: { value: '23.83' } });
    fireEvent.blur(length);
    fireEvent.change(idle, { target: { value: '1430' } });
    fireEvent.blur(idle);
    expect(length.getAttribute('aria-invalid')).toBeNull();
    expect(idle.getAttribute('aria-invalid')).toBeNull();
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(within(bar).getByText('2 unsaved changes')).toBeTruthy();
    fireEvent.click(within(bar).getByRole('button', { name: 'Review and confirm with Google' }));
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_ssssssssssss'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'app.settings', params: { appId: 'app_1', sessionTtlMs: DAY, idleTtlMs: DAY }, returnTo: { page: 'sessions', appId: 'app_1' } });
  });

  it('D967 review: on the default limits, changing only the session length is no dead end: the idle timeout, which was the session length and wasn’t typed in, follows it, nothing is flagged, Save is on, and both are sent', async () => {
    const DAY = 23 * H + 50 * 60_000;
    signedIn({ settings: { ...APP.settings, sessionTtlMs: DAY, idleTtlMs: DAY } });
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_ssssssssssss', kind: 'app.settings', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/sessions');
    const length = (await screen.findByLabelText(/^Session length/u)) as HTMLInputElement;
    const idle = screen.getByLabelText(/^Idle timeout/u) as HTMLInputElement;
    fireEvent.change(length, { target: { value: '12' } });
    // Before either field is left: nothing is wrong, and the idle field shows what will be saved.
    expect(idle.value).toBe('720');
    expect(length.getAttribute('aria-invalid')).toBeNull();
    expect(idle.getAttribute('aria-invalid')).toBeNull();
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(within(bar).getByText('2 unsaved changes')).toBeTruthy();
    expect(within(bar).queryByText('Fix the highlighted field to save.')).toBeNull();
    const button = within(bar).getByRole('button', { name: 'Review and confirm with Google' });
    expect(button).toHaveProperty('disabled', false);
    fireEvent.blur(length);
    expect(idle.getAttribute('aria-invalid')).toBeNull();
    // A length out of range: the idle timeout goes back to what is stored, and only the length is flagged.
    fireEvent.change(length, { target: { value: '30' } });
    fireEvent.blur(length);
    expect(idle.value).toBe('1430');
    expect(length.getAttribute('aria-invalid')).toBe('true');
    expect(idle.getAttribute('aria-invalid')).toBeNull();
    expect(within(bar).getByText('Fix the highlighted field to save.')).toBeTruthy();
    fireEvent.change(length, { target: { value: '12' } });
    fireEvent.click(button);
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_ssssssssssss'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'app.settings', params: { appId: 'app_1', sessionTtlMs: 12 * H, idleTtlMs: 12 * H }, returnTo: { page: 'sessions', appId: 'app_1' } });
  });

  it('D967 review: an idle timeout the owner typed doesn’t follow: once longer than a new length it is flagged at once with the number, whichever field was changed, and Save comes back when it is fixed', async () => {
    const DAY = 23 * H + 50 * 60_000;
    // On the default limits, the idle timeout typed first.
    signedIn({ settings: { ...APP.settings, sessionTtlMs: DAY, idleTtlMs: DAY } });
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_ssssssssssss', kind: 'app.settings', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/sessions');
    let length = (await screen.findByLabelText(/^Session length/u)) as HTMLInputElement;
    let idle = screen.getByLabelText(/^Idle timeout/u) as HTMLInputElement;
    fireEvent.change(idle, { target: { value: '600' } });
    fireEvent.change(length, { target: { value: '8' } });
    expect(idle.value).toBe('600');
    expect(idle.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter 480 minutes or less (the session length).')).toBeTruthy();
    let bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(within(bar).getByRole('button', { name: 'Review and confirm with Google' })).toHaveProperty('disabled', true);
    fireEvent.change(idle, { target: { value: '480' } });
    expect(idle.getAttribute('aria-invalid')).toBeNull();
    expect(within(bar).getByRole('button', { name: 'Review and confirm with Google' })).toHaveProperty('disabled', false);
    cleanup();

    // An app on its own limits (12 h and 2 h): the stored idle timeout stays, and a length under it flags it at once.
    signedIn();
    at('/orgs/org_a/apps/app_1/sessions');
    length = (await screen.findByLabelText(/^Session length/u)) as HTMLInputElement;
    idle = screen.getByLabelText(/^Idle timeout/u) as HTMLInputElement;
    fireEvent.change(length, { target: { value: '1' } });
    expect(idle.value).toBe('120');
    expect(idle.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter 60 minutes or less (the session length).')).toBeTruthy();
    bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(within(bar).getByText('Fix the highlighted field to save.')).toBeTruthy();
    fireEvent.change(idle, { target: { value: '60' } });
    expect(idle.getAttribute('aria-invalid')).toBeNull();
    expect(within(bar).getByText('2 unsaved changes')).toBeTruthy();
    // A longer length never flags it.
    fireEvent.change(idle, { target: { value: '120' } });
    fireEvent.change(length, { target: { value: '20' } });
    expect(idle.getAttribute('aria-invalid')).toBeNull();
    expect(within(bar).getByText('1 unsaved change')).toBeTruthy();
  });

  it('D967 review: "23.830" is the same length as the 23.83 shown (no change), and "23.8" is 23 h 48 min, saved as typed with the idle timeout following it', async () => {
    const DAY = 23 * H + 50 * 60_000;
    signedIn({ settings: { ...APP.settings, sessionTtlMs: DAY, idleTtlMs: DAY } });
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_ssssssssssss', kind: 'app.settings', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/sessions');
    const length = (await screen.findByLabelText(/^Session length/u)) as HTMLInputElement;
    const idle = screen.getByLabelText(/^Idle timeout/u) as HTMLInputElement;
    fireEvent.change(length, { target: { value: '23.830' } });
    fireEvent.blur(length);
    expect(length.getAttribute('aria-invalid')).toBeNull();
    expect(idle.value).toBe('1430');
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    fireEvent.change(length, { target: { value: '23.8' } });
    fireEvent.blur(length);
    expect(length.getAttribute('aria-invalid')).toBeNull();
    expect(idle.value).toBe('1428');
    expect(idle.getAttribute('aria-invalid')).toBeNull();
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Review and confirm with Google' }));
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_ssssssssssss'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'app.settings', params: { appId: 'app_1', sessionTtlMs: 23.8 * H, idleTtlMs: 23.8 * H }, returnTo: { page: 'sessions', appId: 'app_1' } });
  });

  it('D967 review: on an app with its own limits, "23.830" typed in is the 23 h 50 min limit, as "23.83" is', async () => {
    signedIn();
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_ssssssssssss', kind: 'app.settings', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/sessions');
    const length = (await screen.findByLabelText(/^Session length/u)) as HTMLInputElement;
    fireEvent.change(length, { target: { value: '23.830' } });
    fireEvent.blur(length);
    expect(length.getAttribute('aria-invalid')).toBeNull();
    // "12.0" is the 12 shown: no change.
    fireEvent.change(length, { target: { value: '12.0' } });
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    fireEvent.change(length, { target: { value: '23.830' } });
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Review and confirm with Google' }));
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_ssssssssssss'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'app.settings', params: { appId: 'app_1', sessionTtlMs: 23 * H + 50 * 60_000 }, returnTo: { page: 'sessions', appId: 'app_1' } });
  });

  it('a logo of the wrong type or over 512 KiB is refused before upload', async () => {
    expect(logoProblem(new File(['GIF89a'], 'a.gif', { type: 'image/gif' }))).toMatch(/PNG, JPEG or WebP/u);
    expect(logoProblem(new File([new Uint8Array(600 * 1024)], 'a.png', { type: 'image/png' }))).toMatch(/limit is 512 KiB/u);
    expect(logoProblem(new File([new Uint8Array(10)], 'a.webp', { type: 'image/webp' }))).toBeNull();
    signedIn();
    at('/orgs/org_a/apps/app_1/branding');
    fireEvent.change(await screen.findByLabelText('Logo file'), { target: { files: [new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' })] } });
    expect(screen.getByText(/not SVG or GIF/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Upload the logo' })).toHaveProperty('disabled', true);
  });

  it('a test app explains why raw signing can’t be turned on; a pending policy blocks a second one with the reason', async () => {
    signedIn({ environment: 'test' });
    at('/orgs/org_a/apps/app_1/signing');
    expect(await screen.findByText(/Test apps never sign raw/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Turn raw signing on/u })).toBeNull();
  });

  it('too many origins at once are flagged once the field is left (validate on blur), and never sent', async () => {
    signedIn();
    at('/orgs/org_a/apps/app_1/origins');
    const many = Array.from({ length: 21 }, (_, i) => `https://a${i}.partner.example`).join('\n');
    const box = await screen.findByLabelText(/Web addresses to add/u);
    fireEvent.change(box, { target: { value: many } });
    // Not while typing: the button is off, the field isn't flagged yet.
    expect(screen.queryByText(/more than 20/u)).toBeNull();
    expect(box.getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByRole('button', { name: 'Review and confirm with Google' })).toHaveProperty('disabled', true);
    fireEvent.blur(box);
    expect(screen.getByText(/more than 20/u)).toBeTruthy();
    expect(box.getAttribute('aria-invalid')).toBe('true');
    // The error is the field's description, so a screen reader reads it with the field.
    expect(box.getAttribute('aria-describedby')).toContain(screen.getByText(/more than 20/u).closest('.jp-error')!.id);
    // Fixed: the error clears as it is typed (the field was already left once).
    fireEvent.change(box, { target: { value: 'https://a.partner.example' } });
    expect(screen.queryByText(/more than 20/u)).toBeNull();
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
  });

  it('a frozen org says why adding is paused, and keeps Remove', async () => {
    signedIn({}, 'owner', 'frozen');
    at('/orgs/org_a/apps/app_1/origins');
    expect(await screen.findByText(/Adding web addresses is paused while Journear has frozen the organisation/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  });
});

describe('empty states and the app overview', () => {
  it('an org with no apps: what to send Hana, in three steps', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    routes['/api/orgs/org_a/apps'] = { body: { apps: [] } };
    at('/orgs/org_a');
    const empty = (await screen.findByText('No apps yet')).parentElement!;
    expect(within(empty).getAllByRole('listitem').map((li) => li.textContent?.split(',')[0])).toEqual(['The app’s name', 'Every origin your app runs on', 'Who owns it and who hears about changes: the Google account of each person who will own the organisation (up to 5; invite them under Members first)']);
    // A scope starts on Hana's shared Google sign-in and Hana never registers a client id a partner sends: the page
    // doesn't ask for one, and points testers at email sign-in while Google is in testing mode.
    expect(empty.textContent).not.toMatch(/Which Google client/u);
    expect(empty.textContent).toContain('Your testers should sign in with email for now');
    expect(empty.textContent).not.toMatch(/[–—]/u);
  });

  it('the checklist ticks what the console can see, and the snippet carries the app’s key', async () => {
    signedIn({ origins: [], keys: [key('k9')] });
    at('/orgs/org_a/apps/app_1');
    const origins = (await screen.findByText('Allow your app’s web addresses')).closest('li')!;
    expect(origins.textContent).toContain('To do');
    expect(screen.getByText('Copy your publishable key').closest('li')!.textContent).toContain('Done');
    expect(screen.getByText(/publishableKey: 'pk_live_k9'/u)).toBeTruthy();
  });

  it('the client snippet names this console’s environment (GET /api/me envName), on screen and in its Copy', async () => {
    signedIn({ environment: 'test', keys: [key('k9')] });
    routes['/api/me'] = { body: { ...ME, envName: 'sandbox-dev' } };
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    at('/orgs/org_a/apps/app_1');
    expect(await screen.findByText(/environment: 'sandbox-dev',/u)).toBeTruthy();
    expect(screen.queryByText(/the environment name Journear gave you/u)).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy client code' })));
    expect(writeText).toHaveBeenCalledWith(clientSnippet('pk_live_k9', 'sandbox-dev'));
    expect(String((writeText.mock.calls[0] as unknown[])[0])).toContain("environment: 'sandbox-dev',");
    // The install step installs from npm by name: no version to fill in.
    expect(screen.getByText('Install the packages from npm:')).toBeTruthy();
    expect(screen.getByText('npm install @hana-id/core @hana-id/web')).toBeTruthy();
  });

  it('without a usable environment name, the snippet keeps the placeholder and says where the name comes from', async () => {
    signedIn({ keys: [key('k9')] });
    at('/orgs/org_a/apps/app_1');
    expect(await screen.findByText(/environment: '…', \/\/ the environment name Journear gave you with the SDK/u)).toBeTruthy();
    for (const bad of [undefined, '', 'Sandbox Dev', "x', evil: '1"]) {
      const code = clientSnippet('pk_test_x', bad);
      expect(code, String(bad)).toContain("environment: '…', // the environment name Journear gave you with the SDK");
    }
    expect(clientSnippet(undefined, 'sandbox-dev')).toContain("publishableKey: 'pk_…',");
  });

  it('a change whose time has passed is in effect: not listed as waiting, no Cancel, no tab dot, step 1 agrees', async () => {
    const now = Date.now();
    // The API before D701 (or a page read before the time) still said `pending` for a change already in force.
    const change = { id: 'gc_7', appId: 'app_1', kind: 'origin_add', origin: 'http://localhost:5173', display: 'http://localhost:5173', idn: false, status: 'pending', proposedByKind: 'hana', proposedBy: 'hana', proposedAt: now - 24 * 60_000, waiver: 'no_session', notifiedAt: now - 20 * 60_000, activeFrom: now - 20 * 60_000 };
    signedIn({ environment: 'test', origins: [{ origin: 'http://localhost:5173', display: 'http://localhost:5173', idn: false, activeFrom: now - 20 * 60_000, changeId: 'gc_7' }], changes: [change] });
    at('/orgs/org_a/apps/app_1');
    const step = (await screen.findByText('Allow your app’s web addresses')).closest('li')!;
    expect(step.textContent).toContain('1 web address is active.');
    expect(screen.queryByText('Changes waiting')).toBeNull();
    expect(screen.queryByText(/Pending: active from/u)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Web addresses (origins)' }).querySelector('.tab-dot')).toBeNull();
    // The Origins tab shows it as active, with Remove, and nothing waiting.
    fireEvent.click(screen.getByRole('link', { name: 'Web addresses (origins)' }));
    const row = (await screen.findAllByText('http://localhost:5173')).map((e) => e.closest('tr')).find(Boolean)!;
    expect(within(row).getByText('Working now')).toBeTruthy();
    expect(screen.queryByText('Web addresses waiting to take effect')).toBeNull();
    // The Tech Lead's label (D930): the tab and the page's heading say "Web addresses (origins)"; the rest says web address.
    expect(screen.getByRole('heading', { name: 'Web addresses (origins)' })).toBeTruthy();
    // The add form shows only once the on-chain owner read answers (Origins.tsx useChainOwner, its own request after
    // the page's): wait for it. A synchronous getBy here failed whenever that read came back after the rows (D985).
    expect(await screen.findByLabelText(/^Web addresses to add/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('an announced change still ahead: waiting with Cancel and its next step not reached; at its time the app is read once more and it moves to in effect', async () => {
    signedIn();
    // The change's time is set when the page's read is answered (300 ms after it), not when the test starts: however
    // long the page takes to get that far, the change is still ahead when it is first drawn.
    let at0 = 0;
    let reads = 0;
    routes['/api/orgs/org_a/apps/app_1'] = () => {
      reads++;
      if (reads === 1) at0 = Date.now() + 300;
      const pending = { id: 'gc_8', appId: 'app_1', kind: 'origin_add', origin: 'https://new.partner.example', display: 'https://new.partner.example', idn: false, status: reads === 1 ? 'pending' : 'active', proposedByKind: 'hana', proposedBy: 'hana', proposedAt: at0 - 120_000, notifiedAt: at0 - 60_000, activeFrom: at0 };
      return { body: { app: { ...APP, origins: [...APP.origins, { origin: 'https://new.partner.example', display: 'https://new.partner.example', idn: false, activeFrom: at0, changeId: 'gc_8' }], changes: [pending] } } };
    };
    at('/orgs/org_a/apps/app_1');
    const item = (await screen.findByText('Add web address https://new.partner.example')).closest('li')!;
    expect(screen.getByText('Changes waiting')).toBeTruthy();
    expect(within(item).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    const track = within(item).getByRole('list', { name: 'Progress of this change' });
    expect([...track.querySelectorAll('li')].map((li) => li.className)).toEqual(['done', 'done', 'current']);
    expect(within(track).getByText('Takes effect')).toBeTruthy();
    expect(within(track).queryByText('In effect')).toBeNull();
    // The re-read itself is waited for, not only the panel going: the timer's own render already drops the panel (the
    // change's time has passed on the clock), one step before its effect sends the request.
    await waitFor(() => expect(reads).toBe(2), { timeout: 4000 });
    await waitFor(() => expect(screen.queryByText('Changes waiting')).toBeNull());
    expect(reads).toBe(2);
    expect(screen.getByText('Allow your app’s web addresses').closest('li')!.textContent).toContain('2 web addresses are active.');
  });

  it('a reader’s clock 3 h fast: a change the server says is still ahead keeps Cancel and its timeline not reached', async () => {
    const real = Date.now.bind(Date);
    const serverT = real();
    const change = { id: 'gc_f', appId: 'app_1', kind: 'origin_add', origin: 'https://new.partner.example', display: 'https://new.partner.example', idn: false, status: 'pending', proposedByKind: 'hana', proposedBy: 'hana', proposedAt: serverT - 120_000, notifiedAt: serverT - 60_000, activeFrom: serverT + H };
    signedIn();
    const body = { ...APP, origins: [...APP.origins, { origin: 'https://new.partner.example', display: 'https://new.partner.example', idn: false, activeFrom: serverT + H, changeId: 'gc_f' }], changes: [change] };
    routes['/api/orgs/org_a/apps/app_1'] = () => ({ body: { app: body, now: real() } });
    vi.spyOn(Date, 'now').mockImplementation(() => real() + 3 * H);
    at('/orgs/org_a/apps/app_1');
    const item = (await screen.findByText('Add web address https://new.partner.example')).closest('li')!;
    expect(screen.getByText('Changes waiting')).toBeTruthy();
    expect(within(item).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    const track = within(item).getByRole('list', { name: 'Progress of this change' });
    expect([...track.querySelectorAll('li')].map((li) => li.className)).toEqual(['done', 'done', 'current']);
    // Counted on the server's clock: about an hour ahead, never "due".
    expect(item.textContent).toMatch(/\(in (59 min|1 h)\)/u);
    expect(screen.getByText('Allow your app’s web addresses').closest('li')!.textContent).toContain('1 web address is active, 1 waiting.');
    expect(screen.getByRole('link', { name: /Web addresses/u }).querySelector('.tab-dot')).not.toBeNull();
  });

  it('a reader’s clock 3 h slow: a change in force on the server isn’t waiting, and one due shortly is re-read at the server’s time', async () => {
    const real = Date.now.bind(Date);
    signedIn();
    // The server's time is taken when the page's read is answered, not when the test starts: the change due 300 ms
    // later is still ahead when the page is first drawn, however long the page takes to get that far.
    let serverT = 0;
    let reads = 0;
    routes['/api/orgs/org_a/apps/app_1'] = () => {
      reads++;
      if (reads === 1) serverT = real();
      const passed = { id: 'gc_p', appId: 'app_1', kind: 'origin_add', origin: 'http://localhost:5173', display: 'http://localhost:5173', idn: false, status: 'pending', proposedByKind: 'hana', proposedBy: 'hana', proposedAt: serverT - 240_000, notifiedAt: serverT - 60_000, activeFrom: serverT - 60_000 };
      const soon = { ...passed, id: 'gc_s', origin: 'https://new.partner.example', display: 'https://new.partner.example', activeFrom: serverT + 300 };
      const origins = [...APP.origins, { origin: 'http://localhost:5173', display: 'http://localhost:5173', idn: false, activeFrom: passed.activeFrom, changeId: 'gc_p' }, { origin: 'https://new.partner.example', display: 'https://new.partner.example', idn: false, activeFrom: soon.activeFrom, changeId: 'gc_s' }];
      return { body: { app: { ...APP, origins, changes: [passed, reads === 1 ? soon : { ...soon, status: 'active' }] }, now: real() } };
    };
    vi.spyOn(Date, 'now').mockImplementation(() => real() - 3 * H);
    at('/orgs/org_a/apps/app_1');
    expect(await screen.findByText('Add web address https://new.partner.example')).toBeTruthy();
    expect(screen.queryByText('Add web address http://localhost:5173')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
    // As above: the re-read is waited for, not only the panel going.
    await waitFor(() => expect(reads).toBe(2), { timeout: 4000 });
    await waitFor(() => expect(screen.queryByText('Changes waiting')).toBeNull());
    expect(reads).toBe(2);
    expect(screen.getByText('Allow your app’s web addresses').closest('li')!.textContent).toContain('3 web addresses are active.');
  });

  it('the re-read at the next effective time: one timer, one reload, no polling; nothing set when nothing waits on a clock', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const t0 = Date.now();
      const change = (activeFrom: number | null, status = 'pending') => ({ id: `gc_${activeFrom}`, appId: 'app_1', kind: 'policy_set', status, proposedByKind: 'member', proposedBy: 'usr_a', proposedAt: t0 - 1, activeFrom });
      const app = (changes: unknown[], origins: unknown[] = APP.origins) => ({ ...APP, changes, origins }) as unknown as AppDetail;
      expect(nextEffectAt(app([change(t0 + 5_000), change(t0 + 2_000), change(null), change(t0 - 1)]), t0)).toBe(t0 + 2_000);
      expect(nextEffectAt(app([change(t0 + 2_000, 'active')], [{ origin: 'https://o.example', display: 'https://o.example', idn: false, activeFrom: t0 + 9_000 }]), t0)).toBe(t0 + 9_000);
      expect(nextEffectAt(app([change(t0 - 1), change(null)]), t0)).toBeNull();
      const reload = vi.fn();
      const h = renderHook(({ a }: { a: AppDetail }) => useReloadAtNextEffect(a, reload), { initialProps: { a: app([change(t0 + 60_000)]) } });
      vi.advanceTimersByTime(60_999);
      expect(reload).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(reload).toHaveBeenCalledTimes(1);
      // The re-read's answer: nothing ahead any more, so no further timer however long the page stays open.
      h.rerender({ a: app([change(t0 + 60_000, 'active')]) });
      vi.advanceTimersByTime(7 * 24 * H);
      expect(reload).toHaveBeenCalledTimes(1);
      h.unmount();
      // A reader's clock 3 h fast (offset -3 h): the timer still waits for the server's time, not the reader's.
      const fast = vi.fn();
      const serverT = Date.now() - 3 * H;
      const h2 = renderHook(() => useReloadAtNextEffect(app([change(serverT + 60_000)]), fast, -3 * H));
      vi.advanceTimersByTime(60_999);
      expect(fast).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(fast).toHaveBeenCalledTimes(1);
      h2.unmount();
      expect(clockOffset(1_000, 400)).toBe(600);
      expect(clockOffset(undefined, 400)).toBe(0);
      expect(clockOffset('1000', 400)).toBe(0);
      expect(clockOffset(Number.NaN, 400)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a web address just added: “Sending the email…”, then “Working now” by itself; a re-read that fails keeps the page and goes on', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const t0 = Date.now();
      const origin = 'https://new.partner.example';
      let reads = 0;
      signedIn();
      routes['/api/orgs/org_a/apps/app_1'] = () => {
        reads++;
        if (reads === 2) return { status: 503, body: { error: { code: 'near_unavailable', message: 'x' } } };
        const done = reads > 3;
        const change = { id: 'gc_9', appId: 'app_1', kind: 'origin_add', origin, display: origin, idn: false, status: 'pending', proposedByKind: 'member', proposedBy: 'usr_a', proposedAt: t0, ...(done ? { notifiedAt: t0, activeFrom: t0 } : {}) };
        return { body: { app: { ...APP, origins: [...APP.origins, { origin, display: origin, idn: false, activeFrom: done ? t0 : null, changeId: 'gc_9' }], changes: [change] }, now: Date.now() } };
      };
      at('/orgs/org_a/apps/app_1/origins');
      const row = async () => (await screen.findAllByText(origin)).map((e) => e.closest('tr')).find(Boolean)!;
      expect(within(await row()).getByText('Sending the email…')).toBeTruthy();
      expect(reads).toBe(1);
      for (const n of [2, 3, 4]) {
        await act(async () => void vi.advanceTimersByTime(3000));
        await waitFor(() => expect(reads).toBe(n));
        expect(within(await row())).toBeTruthy();
      }
      await waitFor(async () => expect(within(await row()).getByText('Working now')).toBeTruthy());
      await act(async () => void vi.advanceTimersByTime(60_000));
      expect(reads).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the re-reads while an email goes out: only for a member’s web address not announced yet, slower after a minute, none after 15', () => {
    const c = { id: 'gc_9', appId: 'app_1', kind: 'origin_add', status: 'pending', proposedByKind: 'member', proposedBy: 'usr_a', proposedAt: 1_000_000 };
    const of = (o: object, now: number) => sendingReadIn({ ...APP, changes: [{ ...c, ...o }] } as unknown as AppDetail, now);
    expect(of({}, 1_000_000)).toBe(3000);
    expect(of({}, 1_060_000)).toBe(30_000);
    expect(of({}, 1_000_000 + 15 * 60_000)).toBeNull();
    for (const o of [{ notifiedAt: 1 }, { status: 'cancelled' }, { proposedByKind: 'platform' }, { proposedByKind: 'hana' }, { kind: 'policy_set' }]) expect(of(o, 1_000_000)).toBeNull();
  });

  it('the review’s outcome says the email is going out, not that there is a wait', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/actions/act_111111111111'] = { body: { id: 'act_111111111111', kind: 'origin.add', status: 'ok', decoded: { appId: 'app_1', appName: 'Wallet', add: [{ origin: 'https://a.partner.example', display: 'https://a.partner.example', idn: false }], remove: [] }, outcome: { status: 'ok' }, expiresAt: Date.now() + 60_000 } };
    at('/actions/act_111111111111');
    expect(await screen.findByText(/Done\. Journear is emailing your organisation\. The app’s page shows when it works\./u)).toBeTruthy();
    expect(document.body.textContent).not.toContain('security delay');
  });

  it('a guarded change: where it is (not announced yet), who asked, and Cancel after a confirm', async () => {
    const change = { id: 'gc_9', appId: 'app_1', kind: 'origin_add', origin: 'https://new.partner.example', display: 'https://new.partner.example', idn: false, status: 'pending', proposedByKind: 'member', proposedBy: 'usr_a', proposedAt: 0 };
    signedIn({ changes: [change] });
    routes['/api/orgs/org_a/members'] = { body: { members: [{ userId: 'usr_a', email: 'me@partner.example', role: 'owner', roleSince: 0, addedBy: 'hana', addedAt: 0, disabled: false }], invites: [], grants: [] } };
    routes['/api/orgs/org_a/changes/gc_9/cancel'] = { body: { ...change, status: 'cancelled' } };
    at('/orgs/org_a/apps/app_1/origins');
    const item = (await screen.findByText('Add web address https://new.partner.example')).closest('li')!;
    await waitFor(() => expect(item.textContent).toContain('Requested by me@partner.example'));
    expect(within(item).getByText('Not sent yet')).toBeTruthy();
    expect(item.textContent).toContain('Sending the email.');
    expect(screen.getByText('Each change is emailed to your organisation’s security contacts first. Until it takes effect, any owner can cancel it here, or anyone with the email can use its link.')).toBeTruthy();
    fireEvent.click(within(item).getByRole('button', { name: 'Cancel' }));
    expect(posted('/api/orgs/org_a/changes/gc_9/cancel')).toBe(false);
    await act(async () => fireEvent.click(within(item).getByRole('button', { name: 'Cancel this change' })));
    await waitFor(() => expect(posted('/api/orgs/org_a/changes/gc_9/cancel')).toBe(true));
  });
});

describe('the fresh sign-in page', () => {
  it('says when the change takes effect, which account to use, and goes back to the app’s section', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/actions/act_111111111111'] = { body: { id: 'act_111111111111', kind: 'origin.add', status: 'pending', decoded: { appId: 'app_1', appName: 'Wallet', add: [{ origin: 'https://a.partner.example', display: 'https://a.partner.example', idn: false }], remove: [] }, expiresAt: Date.now() + 4 * 60_000 } };
    at('/actions/act_111111111111');
    expect(await screen.findByText('It works after we’ve emailed your organisation. An owner can remove it at any time.')).toBeTruthy();
    expect(await screen.findByText('me@partner.example', { selector: 'strong' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Back to Wallet/u }).getAttribute('href')).toBe('/orgs/org_a/apps/app_1/origins');
  });

  it('once the 5 minutes are up on the reader’s clock, the confirm button is gone', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/actions/act_222222222222'] = { body: { id: 'act_222222222222', kind: 'member.remove', status: 'pending', decoded: { userId: 'usr_b', email: 'b@partner.example' }, expiresAt: Date.now() - 1000 } };
    at('/actions/act_222222222222');
    expect(await screen.findByText(/This confirmation expired/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with Google' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to members' }).getAttribute('href')).toBe('/orgs/org_a/members');
  });

  it('a settings change shows each value now and after', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/actions/act_333333333333'] = { body: { id: 'act_333333333333', kind: 'app.settings', status: 'pending', decoded: { appId: 'app_1', appName: 'Wallet', from: APP.settings, changes: { sessionTtlMs: 8 * H } }, expiresAt: Date.now() + 60_000 } };
    at('/actions/act_333333333333');
    const row = (await screen.findByText('Session length')).closest('tr')!;
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Session length', '12 h', '8 h']);
  });

  it('D967: the default limits read "23 h 50 min" wherever a length is shown (the review of a change, the settings a viewer sees), never "1430 min"', async () => {
    const DAY = 23 * H + 50 * 60_000;
    expect([DAY, 12 * H, 90 * 60_000, H, 30 * 60_000, 45_000, 48 * H, 25 * H + 60_000].map((ms) => duration(ms))).toEqual(['23 h 50 min', '12 h', '1 h 30 min', '1 h', '30 min', '45 s', '2 d', '25 h 1 min']);
    // A session length or idle timeout of a day or more reads in days, hours and minutes, never as a count of hours (D1008).
    expect([DAY, 12 * H, 45_000, 24 * H, 48 * H, 25 * H + 60_000, 100 * H, 7 * 24 * H - 10 * 60_000].map((ms) => sessionSpan(ms))).toEqual(['23 h 50 min', '12 h', '45 s', '1 d', '2 d', '1 d 1 h 1 min', '4 d 4 h', '6 d 23 h 50 min']);
    routes['/api/me'] = { body: ME };
    routes['/api/actions/act_444444444444'] = {
      body: { id: 'act_444444444444', kind: 'app.settings', status: 'pending', decoded: { appId: 'app_1', appName: 'Wallet', from: { ...APP.settings, sessionTtlMs: DAY, idleTtlMs: DAY }, changes: { idleTtlMs: 2 * H } }, expiresAt: Date.now() + 60_000 },
    };
    at('/actions/act_444444444444');
    const row = (await screen.findByText('Idle timeout')).closest('tr')!;
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Idle timeout', '23 h 50 min', '2 h']);
    cleanup();
    signedIn({ settings: { ...APP.settings, sessionTtlMs: DAY, idleTtlMs: DAY } }, 'viewer');
    at('/orgs/org_a/apps/app_1/sessions');
    const term = await screen.findByText('Session length');
    expect(term.nextElementSibling!.textContent).toBe('23 h 50 min');
    expect(screen.getByText('Idle timeout').nextElementSibling!.textContent).toBe('23 h 50 min');
  });

  it('D1008: a 7-day session length reads "6 d 23 h 50 min" in the review of a change and in the settings a viewer sees, never "167 h 50 min"', async () => {
    const WEEK = 7 * 24 * H - 10 * 60_000;
    routes['/api/me'] = { body: ME };
    routes['/api/actions/act_555555555555'] = {
      body: { id: 'act_555555555555', kind: 'app.settings', status: 'pending', decoded: { appId: 'app_1', appName: 'Wallet', from: APP.settings, changes: { sessionTtlMs: WEEK } }, expiresAt: Date.now() + 60_000 },
    };
    at('/actions/act_555555555555');
    const row = (await screen.findByText('Session length')).closest('tr')!;
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Session length', '12 h', '6 d 23 h 50 min']);
    cleanup();
    signedIn({ settings: { ...APP.settings, sessionTtlMs: WEEK, idleTtlMs: 100 * H, sessionTtlMaxMs: WEEK } }, 'viewer');
    at('/orgs/org_a/apps/app_1/sessions');
    const term = await screen.findByText('Session length');
    expect(term.nextElementSibling!.textContent).toBe('6 d 23 h 50 min');
    expect(screen.getByText('Idle timeout').nextElementSibling!.textContent).toBe('4 d 4 h');
    expect(document.body.textContent).not.toContain('167 h');
  });

  it('a length that is not whole minutes (23.99 h typed is 86 364 s): "about" the nearest minute on the app\'s pages, exact to the second in the review of a change, never a count of seconds', async () => {
    const odd = Math.round(23.99 * H); // 23 h 59 min 24 s
    const long = Math.round(100.33 * H); // 4 d 4 h 19 min 48 s
    expect([odd, long, Math.round(1.01 * H), 90_500, 45_000, 23 * H + 50 * 60_000].map((ms) => duration(ms))).toEqual(['about 23 h 59 min', 'about 100 h 20 min', 'about 1 h 1 min', 'about 2 min', '45 s', '23 h 50 min']);
    expect([odd, long].map((ms) => sessionSpan(ms))).toEqual(['about 23 h 59 min', 'about 4 d 4 h 20 min']);
    expect([odd, long, Math.round(1.01 * H), 90_500, 45_000, 23 * H + 50 * 60_000].map((ms) => duration(ms, { exact: true }))).toEqual(['23 h 59 min 24 s', '100 h 19 min 48 s', '1 h 36 s', '1 min 31 s', '45 s', '23 h 50 min']);
    expect([odd, long, 7 * 24 * H - 10 * 60_000].map((ms) => sessionSpan(ms, { exact: true }))).toEqual(['23 h 59 min 24 s', '4 d 4 h 19 min 48 s', '6 d 23 h 50 min']);
    // Rounding up to a whole day or hour reads in that unit.
    expect([24 * H - 20_000, 2 * H - 10_000].map((ms) => sessionSpan(ms))).toEqual(['about 1 d', 'about 2 h']);
    // A value that is whole minutes only to the nearest second (59 min 59.6 s, 1.00001 h, 59.6 s): in minutes too,
    // never "3600 s" or "60 s"; under a minute to the nearest second stays in seconds.
    const nearly = [3_599_600, 3_600_036, 59_600, 59_400];
    expect(nearly.map((ms) => duration(ms))).toEqual(['about 1 h', 'about 1 h', 'about 1 min', '59 s']);
    expect(nearly.map((ms) => duration(ms, { exact: true }))).toEqual(['1 h', '1 h', '1 min', '59 s']);
    expect(nearly.map((ms) => sessionSpan(ms, { exact: true }))).toEqual(['1 h', '1 h', '1 min', '59 s']);
    // The review of a change says exactly what will be saved.
    routes['/api/me'] = { body: ME };
    routes['/api/actions/act_666666666666'] = {
      body: { id: 'act_666666666666', kind: 'app.settings', status: 'pending', decoded: { appId: 'app_1', appName: 'Wallet', from: APP.settings, changes: { sessionTtlMs: long, idleTtlMs: odd } }, expiresAt: Date.now() + 60_000 },
    };
    at('/actions/act_666666666666');
    const row = (await screen.findByText('Session length')).closest('tr')!;
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Session length', '12 h', '4 d 4 h 19 min 48 s']);
    expect(within(screen.getByText('Idle timeout').closest('tr')!).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Idle timeout', '2 h', '23 h 59 min 24 s']);
    cleanup();
    // The settings a viewer sees: to the nearest minute, marked "about".
    signedIn({ settings: { ...APP.settings, sessionTtlMs: long, idleTtlMs: odd, sessionTtlMaxMs: 7 * 24 * H - 10 * 60_000 } }, 'viewer');
    at('/orgs/org_a/apps/app_1/sessions');
    expect((await screen.findByText('Session length')).nextElementSibling!.textContent).toBe('about 4 d 4 h 20 min');
    expect(screen.getByText('Idle timeout').nextElementSibling!.textContent).toBe('about 23 h 59 min');
    expect(document.body.textContent).not.toMatch(/\d{4,} s/u);
  });
});

describe('navigation', () => {
  it('several organisations: the sidebar switcher goes to the one picked', async () => {
    routes['/api/me'] = { body: { ...ME, memberships: [...ME.memberships, { orgId: 'org_b', orgName: 'Beta', status: 'active', role: 'viewer' }] } };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    routes['/api/orgs/org_b'] = { body: { org: { id: 'org_b', name: 'Beta', status: 'active' }, role: 'viewer' } };
    routes['/api/orgs/org_a/apps'] = { body: { apps: [] } };
    routes['/api/orgs/org_b/apps'] = { body: { apps: [] } };
    at('/orgs/org_a');
    fireEvent.change(await screen.findByLabelText('Organisation'), { target: { value: 'org_b' } });
    await waitFor(() => expect(window.location.pathname).toBe('/orgs/org_b'));
    expect(await screen.findByText('You’re a viewer')).toBeTruthy();
  });

  it('an unknown page inside an org says so and links back to the apps', async () => {
    signedIn();
    at('/orgs/org_a/nothing-here');
    expect(await screen.findByText('There’s no page here')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to your apps' }).getAttribute('href')).toBe('/orgs/org_a');
  });

  it('the console’s router draws each navigation at once, not as a React transition (useTransitions false; D948)', () => {
    let seen: boolean | undefined | 'unset' = 'unset';
    function Probe() {
      seen = useContext(UNSAFE_NavigationContext).useTransitions;
      return null;
    }
    render(
      <ConsoleRouter>
        <Probe />
      </ConsoleRouter>,
    );
    expect(seen).toBe(false);
  });

  it('a link straight to an app’s tab opens it, with or without a slash at the end; an unknown tab says so (D948)', async () => {
    signedIn();
    for (const path of ['/orgs/org_a/apps/app_1/origins', '/orgs/org_a/apps/app_1/origins/']) {
      at(path);
      expect(await screen.findByLabelText(/Web addresses to add/u)).toBeTruthy();
      const tabs = within(screen.getByRole('navigation', { name: 'App sections' }));
      // The tab is marked as the current one; Overview (the app's own URL, `end`) is not.
      expect(tabs.getByRole('link', { name: 'Web addresses (origins)' }).getAttribute('aria-current')).toBe('page');
      expect(tabs.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBeNull();
      expect(window.location.pathname).toBe(path);
      cleanup();
    }
    at('/orgs/org_a/apps/app_1/no-such-tab/');
    expect(await screen.findByText('There’s no page here')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to your apps' }).getAttribute('href')).toBe('/orgs/org_a');
  });

  it('the audit names actions in words, keeps the code, and shows times as dates', async () => {
    expect(actionLabel('key.created')).toBe('Key created');
    expect(actionLabel('step_up.failed')).toBe('Fresh sign-in failed');
    // The same titles as the feed digests (shared, D704): a command-named action reads as what happened.
    expect(actionLabel('invite.revoked')).toBe('Invite revoked');
    expect(actionLabel('some_new.kind')).toBe('Some new kind');
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    const at_ = Date.UTC(2026, 10, 7, 9, 30);
    routes['/api/orgs/org_a/audit'] = { body: { entries: [{ source: 'api', seq: 3, at: 0, kind: 'key.rotated', detail: { oldKeyRevokedAt: at_ }, actorKind: 'member', actorId: 'usr_a', requestId: 'req_12345678' }] } };
    at('/orgs/org_a/audit');
    expect(await screen.findByText('Key rotated')).toBeTruthy();
    expect(screen.getByText('key.rotated')).toBeTruthy();
    expect(screen.queryByText(new RegExp(String(at_), 'u'))).toBeNull();
  });

  it('the audit names who did it for every actor kind; a platform key by its label when known, else its id, in the table and on a waiting change (D916, D930)', async () => {
    const api = (actorKind: string, actorId: string) => ({ source: 'api', seq: 7, at: 0, kind: 'origin.proposed', detail: {}, actorKind, actorId, requestId: 'req_who12345' }) as PartnerAuditEntry;
    const words: Record<(typeof ACTOR_KINDS)[number], string> = { member: 'a member', hana: 'Journear', system: 'system', link: 'emailed link', platform: 'your backend (platform key pkc_Nt4Wq8Rb2m)' };
    for (const k of ACTOR_KINDS) expect(who(api(k, k === 'platform' ? 'pkc_Nt4Wq8Rb2m' : `id_${k}`)), k).toBe(words[k]);
    // The console's own rows: a member by their address; the console never records a platform row.
    for (const k of AUDIT_LOG_ACTOR_KINDS) expect(who({ source: 'console', seq: 1, at: 0, actorKind: k, actorId: 'x', actorEmail: 'me@partner.example', action: 'a.b', details: {}, requestId: 'req_who12345', outcome: 'ok' } as PartnerAuditEntry), k).toBe(k === 'member' ? 'me@partner.example' : words[k]);
    const change = (proposedByKind: string, proposedBy: string, requestCountry?: string) => ({ id: 'gc_1', appId: 'app_1', kind: 'origin_add', status: 'pending', proposedByKind, proposedBy, proposedAt: 0, ...(requestCountry ? { requestCountry } : {}) }) as GuardedChange;
    const proposers: Record<(typeof PROPOSER_KINDS)[number], string> = { member: 'a member (from SG)', hana: 'Journear (from SG)', system: 'the system (from SG)', platform: 'your backend (platform key pkc_Nt4Wq8Rb2m) (from SG)' };
    for (const k of PROPOSER_KINDS) expect(proposer(change(k, 'pkc_Nt4Wq8Rb2m', 'SG')), k).toBe(proposers[k]);
    // With the org's key labels (the app answer's `keyLabels`): the key's label.
    expect(proposer(change('platform', 'pkc_Nt4Wq8Rb2m'), { pkc_Nt4Wq8Rb2m: 'Production backend' })).toBe('your backend (platform key “Production backend”)');
    expect(who(api('platform', 'pkc_Nt4Wq8Rb2m'), { pkc_Nt4Wq8Rb2m: 'Production backend' })).toBe('your backend (platform key “Production backend”)');
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    routes['/api/orgs/org_a/audit'] = { body: { entries: [api('platform', 'pkc_Nt4Wq8Rb2m'), api('member', 'usr_1')], keyLabels: { pkc_Nt4Wq8Rb2m: 'Production backend' } } };
    at('/orgs/org_a/audit');
    expect(await screen.findByText('your backend (platform key “Production backend”)')).toBeTruthy();
    expect(screen.getByText('pkc_Nt4Wq8Rb2m')).toBeTruthy();
    expect(screen.getAllByText('Web address asked for')).toHaveLength(2);
    // The filter keeps only the backend's rows.
    fireEvent.click(screen.getByLabelText('Only what your backend did with its platform key'));
    expect(screen.getAllByText('Web address asked for')).toHaveLength(1);
    expect(screen.queryByText('a member')).toBeNull();
    // D930: an owner's take-over of the backend's suspension reads as such, its code kept, in both logs.
    expect(entryLabel('app.suspended', { suspendedBy: 4, takenOver: true })).toBe('Suspension taken over from your backend');
    expect(entryLabel('suspension.set', { bit: 4, takenOver: true })).toBe('Suspension taken over from your backend');
    expect(entryLabel('app.suspended', { suspendedBy: 4 })).toBe('App suspended');
  });

  it('an owner’s take-over of the backend’s suspension reads as such on the Audit page (D930)', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    routes['/api/orgs/org_a/audit'] = {
      body: { entries: [{ source: 'console', seq: 9, at: 0, actorKind: 'member', actorId: 'usr_1', actorEmail: 'me@partner.example', appId: 'app_1', action: 'app.suspended', target: 'app_1', details: { suspendedBy: 4, takenOver: true }, requestId: 'req_takeover1', outcome: 'ok' }] },
    };
    at('/orgs/org_a/audit');
    expect(await screen.findByText('Suspension taken over from your backend')).toBeTruthy();
    expect(screen.getByText('app.suspended')).toBeTruthy();
  });

  it('a staff passkey stop reads on the Audit page as one sentence, its reason said once (D1005)', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    routes['/api/orgs/org_a/audit'] = {
      body: {
        entries: [
          { source: 'api', seq: 3, at: 0, appId: 'app_1', kind: 'passkey.stop_set', detail: { reason: 'the contract refused proofs, cause unknown' }, actorKind: 'hana', actorId: 'cli:staff', requestId: 'cli_1' },
          { source: 'api', seq: 4, at: 1, appId: 'app_1', kind: 'passkey.stop_cleared', detail: { reason: 'fixed' }, actorKind: 'hana', actorId: 'cli:staff', requestId: 'cli_2' },
        ],
      },
    };
    at('/orgs/org_a/audit');
    expect(await screen.findByText('Journear paused passkey sign-in for this app. Other ways to sign in still work. Reason: the contract refused proofs, cause unknown')).toBeTruthy();
    expect(screen.getByText('Journear turned passkey sign-in back on for this app. Reason: fixed')).toBeTruthy();
    expect(screen.getByText('passkey.stop_set')).toBeTruthy();
    // Not again in the details column.
    expect(document.body.textContent!.split('the contract refused proofs, cause unknown')).toHaveLength(2);
  });

  it('the audit’s details read as words: dates, null as none, lists of objects as plain lists, unknown keys kept', async () => {
    const t = Date.UTC(2026, 10, 11, 5, 5);
    const created = { source: 'api', seq: 5, at: t - 240_000, appId: 'app_1', kind: 'app.created', detail: { name: 'Rewards', plan: 'free', environment: 'test', keyId: 'key_1', scopeCreated: true, newOrg: true, waiver: 'no_session', origins: [{ changeId: 'gc_1', origin: 'http://localhost:5173' }] }, actorKind: 'hana', actorId: 'hana', requestId: 'req_created1' };
    const announced = { source: 'api', seq: 6, at: t, appId: 'app_1', kind: 'change.announced', detail: { changeId: 'gc_1', kind: 'origin_add', origin: 'http://localhost:5173', policyId: null, activeFrom: t, waiver: 'no_session', channel: 'email' }, actorKind: 'system', actorId: 'admin', requestId: 'req_announce1' };
    // A null field reads "none" (D704 amends D703: a field cleared to null is a change worth seeing).
    expect(detail(announced as PartnerAuditEntry)).toBe(`app_1 · change id: gc_1 · kind: origin_add · origin: http://localhost:5173 · policy id: none · active from: ${when(t)} · waiver: no_session · channel: email`);
    expect(detail(created as PartnerAuditEntry)).toBe('app_1 · name: Rewards · plan: free · environment: test · key id: key_1 · scope created: yes · new org: yes · waiver: no_session · origins: change id: gc_1, origin: http://localhost:5173');
    // Unknown keys and shapes are still shown (nothing hidden), empty lists say so, nested objects read as fields.
    expect(detailFields({ someNewThing: 7, list: ['a', 'b'], empty: [], nested: { untilAt: null, note: 'x' }, flag: false, snake_case: 'y' })).toEqual(['some new thing: 7', 'list: a; b', 'empty: none', 'nested: until at: none, note: x', 'flag: no', 'snake case: y']);
    expect(detailValue('policyId', null)).toBe('none');
    expect(detailValue('policyId', undefined)).toBeNull();
    // A member-chosen value can't pose as another field: it is quoted.
    expect(detailFields({ name: 'Shop · waived: yes' })).toEqual(['name: "Shop · waived: yes"']);
    expect(detailValue('count', 1794373559173)).toBe('1794373559173');
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    routes['/api/orgs/org_a/audit'] = { body: { entries: [announced, created] } };
    at('/orgs/org_a/audit');
    expect(await screen.findByText('Change announced by email')).toBeTruthy();
    expect(screen.getByText('change.announced')).toBeTruthy();
    expect(screen.queryByText(new RegExp(String(t), 'u'))).toBeNull();
    expect(screen.queryByText(/policyId|null|\[\{/u)).toBeNull();
    expect(screen.getByText(/origins: change id: gc_1, origin: http:\/\/localhost:5173/u)).toBeTruthy();
  });
});
