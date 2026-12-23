// How the console reads for an app by its ways to sign in: an email-only app's pages say nothing about Google for its
// users (no Google client, shared login or test list, no "turn email off"); the pages of an app with Google are held to
// a snapshot taken before email-only apps existed.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSession } from '../src/api.ts';
import { App } from '../src/App.tsx';
import { ConsoleRouter } from '../src/router.tsx';

const ME = { user: { id: 'usr_a', email: 'me@partner.example' }, memberships: [{ orgId: 'org_a', orgName: 'Acme', status: 'active', role: 'owner' }] };
const GOOGLE = '123-abc.apps.googleusercontent.com';
const BASE = '/orgs/org_a/apps/app_1';

type Methods = 'google' | 'email' | 'google,email';
interface Setup {
  methods: Methods;
  role?: 'owner' | 'viewer';
  client?: string | null;
  /** The scope page's `emailOnly`; the settings' clients and shared login follow. */
  scope?: Record<string, unknown>;
  scopeEmailOnly?: boolean;
  emailScope?: unknown;
  changes?: Record<string, unknown>;
  noApps?: boolean;
  /** The API didn't say how users sign in. */
  unread?: boolean;
  /** An owner of the organisation who isn't an on-chain owner. */
  drift?: boolean;
}

let routes: Record<string, unknown>;
beforeEach(() => {
  resetSession();
  routes = {};
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input).replace(/^https?:\/\/[^/]+/u, '');
    return url in routes
      ? new Response(JSON.stringify(routes[url]), { status: 200, headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }), { status: 404, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setUp(s: Setup) {
  const role = s.role ?? 'owner';
  const settings = { persistence: 'session', sessionTtlMs: 43_200_000, idleTtlMs: 1_800_000, googleWebClientId: s.client ?? null, rawSign: 'off', policy: null, loginMethods: s.methods };
  const app = { id: 'app_1', name: 'Wallet', scopeId: 's1', environment: 'test', suspendedBy: 0, deleted: false, activeOrigins: 0, pendingChanges: 0, createdAt: 0, orgId: 'org_a', originsVersion: 1, settingsVersion: 7, origins: [], settings, changes: [], keys: [{ id: 'key_1', prefix: 'pk_test_', key: 'pk_test_abc', createdBy: 'hana', createdAt: 0 }] };
  const email = s.methods !== 'google';
  routes = {
    '/api/me': ME,
    '/api/orgs/org_a': { org: { id: 'org_a', name: 'Acme', status: 'active' }, role },
    '/api/orgs/org_a/members': { members: [], invites: [], grants: [] },
    '/api/orgs/org_a/apps': { apps: s.noApps ? [] : [app] },
    '/api/orgs/org_a/apps/app_1': { app },
    '/api/orgs/org_a/apps/app_1/email': { emailOn: email, scopeId: 's1', scope: s.emailScope ?? { clientOnChain: email, pending: null, youAreOnChainOwner: true }, otherAppsEmailOn: 0, available: true, deliverability: { days: [] } },
    '/api/orgs/org_a/scopes/s1': {
      scope: { id: 's1', actionNonce: 4, allowShared: s.methods !== 'email', clients: email ? [{ provider: 'email', aud: 'email:s1' }] : [], owners: [{ kind: 'member', userId: 'usr_a', email: 'me@partner.example', orgOwner: true }], pending: [], ...s.scope },
      drift: { hasDrift: s.drift === true, missingOnChain: s.drift ? [{ userId: 'usr_b', email: 'b@partner.example' }] : [], notOrgOwners: [], unknownOnChain: 0 },
      youAreOnChainOwner: true,
      ...(s.unread === undefined ? {} : { signInUnread: s.unread }),
      ...(s.scopeEmailOnly === undefined ? {} : { emailOnly: s.scopeEmailOnly }),
    },
    '/api/actions/act_999999999999': { id: 'act_999999999999', kind: 'app.settings', status: 'ok', decoded: { appId: 'app_1', appName: 'Wallet', from: settings, changes: s.changes ?? {} }, expiresAt: 0, outcome: { status: 'ok' } },
  };
}

/** What the page says and offers: its text (one line per block), its controls, its fields' hints. */
async function page(path: string, s: Setup): Promise<string> {
  cleanup();
  setUp(s);
  window.history.replaceState(null, '', path);
  const { container } = render(
    <ConsoleRouter>
      <App />
    </ConsoleRouter>,
  );
  await waitFor(() => {
    expect(container.querySelector('main h1')).toBeTruthy();
    expect(container.querySelector('main .jp-skeleton, main .loading, main [aria-busy="true"]')).toBeNull();
    expect(container.querySelector('main section, main .app-list, main .jp-empty')).toBeTruthy();
  });
  const main = container.querySelector('main')!;
  const lines: string[] = [];
  const walk = (el: Element) => {
    const leaf = el.matches('h1, h2, h3, p, dt, dd, button, a, li:not(:has(*)), th, td, legend, label:not(:has(p)), .jp-badge');
    if (leaf) lines.push(`${el.tagName.toLowerCase()}: ${(el.textContent ?? '').replace(/\s+/gu, ' ').trim()}`);
    if (el.matches('input, textarea')) lines.push(`field: ${el.getAttribute('placeholder') ?? ''}`);
    for (const c of el.children) walk(c);
  };
  walk(main);
  return lines.join('\n');
}

const both = { allowShared: true, clients: [{ provider: 'google', aud: GOOGLE }, { provider: 'email', aud: 'email:s1' }] };

describe('an app with Google reads as it did before email-only apps', () => {
  it.each([
    ['overview, Google only', BASE, { methods: 'google' }],
    ['overview, Google and email, its own client', BASE, { methods: 'google,email', client: GOOGLE }],
    ['login and sessions, owner', `${BASE}/sessions`, { methods: 'google,email', client: GOOGLE }],
    ['login and sessions, viewer', `${BASE}/sessions`, { methods: 'google', role: 'viewer' }],
    ['email login, off', `${BASE}/email`, { methods: 'google' }],
    ['email login, on', `${BASE}/email`, { methods: 'google,email' }],
    ['email login, on, viewer', `${BASE}/email`, { methods: 'google,email', role: 'viewer' }],
    ['email login, one step left', `${BASE}/email`, { methods: 'google,email', emailScope: { clientOnChain: false, pending: null, youAreOnChainOwner: true } }],
    ['wallet settings, shared login', '/orgs/org_a/scopes/s1', { methods: 'google' }],
    ['wallet settings, Google client and email', '/orgs/org_a/scopes/s1', { methods: 'google,email', scope: both }],
    ['wallet settings, shared login off', '/orgs/org_a/scopes/s1', { methods: 'google,email', scope: { ...both, allowShared: false } }],
    ['a change: email on', '/actions/act_999999999999', { methods: 'google', changes: { loginMethods: 'google,email', googleWebClientId: GOOGLE } }],
    ['a change: email off', '/actions/act_999999999999', { methods: 'google,email', client: GOOGLE, changes: { loginMethods: 'google', googleWebClientId: null } }],
    ['the apps list', '/orgs/org_a', { methods: 'google' }],
  ] as [string, string, Setup][])('%s', async (_name, path, s) => {
    expect(await page(path, s)).toMatchSnapshot();
  });
});

describe('an email-only app', () => {
  // What stays: the partner's own console account, which signs in and confirms changes with Google.
  const OWN_ACCOUNT = /fresh Google sign-in as me@partner\.example|confirm it with Google/gu;
  const email = (s: Partial<Setup> = {}): Setup => ({ methods: 'email', scopeEmailOnly: true, ...s });

  it.each([
    ['overview', BASE, email()],
    ['login and sessions, owner', `${BASE}/sessions`, email()],
    ['login and sessions, viewer', `${BASE}/sessions`, email({ role: 'viewer' })],
    ['login and sessions, a client left from before', `${BASE}/sessions`, email({ client: GOOGLE })],
    ['email login', `${BASE}/email`, email()],
    ['email login, viewer', `${BASE}/email`, email({ role: 'viewer' })],
    ['email login, the chain unread', `${BASE}/email`, email({ emailScope: { unavailable: true } })],
    ['wallet settings', '/orgs/org_a/scopes/s1', email()],
    ['wallet settings, an owner from elsewhere', '/orgs/org_a/scopes/s1', email({ scope: { owners: [{ kind: 'other_google' }] } })],
    ['wallet settings, viewer', '/orgs/org_a/scopes/s1', email({ role: 'viewer' })],
    ['no apps yet', '/orgs/org_a', email({ noApps: true })],
  ] as [string, string, Setup][])('%s: nothing about Google for its users', async (name, path, s) => {
    let text = (await page(path, s)).replace(OWN_ACCOUNT, '');
    // Who will own the organisation: a console account too.
    if (name === 'no apps yet') text = text.replace('the Google account of each person who will own the organisation', '');
    expect(text).not.toMatch(/google|shared client|shared login/iu);
  });

  it('is shown as Email only, and turning email off isn’t offered', async () => {
    expect(await page(BASE, email())).toContain('dt: How users sign in\ndd: Email only');
    for (const role of ['owner', 'viewer'] as const) {
      const text = await page(`${BASE}/email`, email({ role }));
      expect(text).toContain('dd: Email only');
      expect(text).not.toMatch(/turn email login off/iu);
    }
  });

  it('its wallet settings list our email sign-in, with nothing to remove or add', async () => {
    const text = await page('/orgs/org_a/scopes/s1', email());
    expect(text).toContain('h2: How users sign in\n');
    expect(document.querySelector('main')!.textContent).toContain('Journear’s email sign-in email:s1');
    expect(text).not.toMatch(/button: (Remove|Propose|Turn)/u);
  });

  const SET_OWNERS = { id: 4, change: { kind: 'SetOwners', owners: [{ kind: 'member', userId: 'usr_b', email: 'b@partner.example', orgOwner: true }] }, unlockAt: 5, executable: true };
  /** What an owner needs whatever the page knows about signing in: the owners, their difference and the waiting change. */
  const ownersAndChanges = (text: string) => {
    expect(text).toContain('Set the on-chain owners to: b@partner.example');
    for (const name of ['Cancel', 'Execute', 'Propose: set the on-chain owners to your organisation’s owners (confirm with Google)']) expect(screen.getByRole('button', { name })).toHaveProperty('disabled', false);
    expect(document.querySelector('main')!.textContent).toMatch(/fresh Google sign-in as me@partner\.example/u);
  };

  it('an owner still sees a waiting change of the owners, the difference in owners and the fresh sign-in hint', async () => {
    ownersAndChanges(await page('/orgs/org_a/scopes/s1', email({ drift: true, scope: { pending: [SET_OWNERS] } })));
  });

  const UNREAD = 'Couldn’t read how users sign in. Try again.';

  it('how users sign in left unread: says so, with its email sign-in and nothing about Google', async () => {
    const text = await page('/orgs/org_a/scopes/s1', email({ scopeEmailOnly: false, unread: true }));
    const main = document.querySelector('main')!;
    expect(main.textContent).toContain(UNREAD);
    expect(main.textContent).toContain('Journear’s email sign-in email:s1');
    // Remove is offered, so what comes after it is said too.
    expect(main.textContent).toMatch(OWN_ACCOUNT);
    expect(text.replace(OWN_ACCOUNT, '')).not.toMatch(/google|shared client|shared login/iu);
  });

  it('an app with Google, how users sign in left unread: Google can still be stopped at once, with its warnings, and not added', async () => {
    const scope = { ...both, clients: [{ ...both.clients[0], googleRemovalWarning: 'stops_all_sign_in' }, both.clients[1]], sharedLoginRemovalWarning: 'locks_out_google_users', pending: [SET_OWNERS] };
    const unread: Setup = { methods: 'google,email', scope, scopeEmailOnly: false, unread: true, drift: true };
    const text = await page('/orgs/org_a/scopes/s1', unread);
    const main = document.querySelector('main')!;
    expect(main.textContent).toContain(UNREAD);
    expect(main.textContent).toContain(`Google sign-in ${GOOGLE}`);
    expect(main.textContent).toContain('Journear’s email sign-in email:s1');
    expect(text).not.toMatch(/Add your own Google client|Propose turning shared login on|Propose adding the client|client-proof/u);
    ownersAndChanges(text);
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2);
    const stops: [HTMLElement, string, string, Record<string, unknown>][] = [
      [screen.getAllByRole('button', { name: 'Remove' })[0]!, 'Remove at once (confirm with Google)', 'This stops all sign-in, email too.', { method: 'remove_client', aud: GOOGLE }],
      [screen.getByRole('button', { name: 'Turn shared login off' }), 'Turn it off at once (confirm with Google)', 'People who use Google to sign in will be locked out.', { method: 'disable_shared_login' }],
    ];
    for (const [open, confirm, warning, params] of stops) {
      // Off while the step before is still being sent (Execute is not: it has its own), and a click on it does nothing then.
      await waitFor(() => expect(open).toHaveProperty('disabled', false));
      fireEvent.click(open);
      expect(main.textContent).toContain(warning);
      vi.mocked(fetch).mockClear();
      fireEvent.click(screen.getByRole('button', { name: confirm }));
      await waitFor(() => {
        const sent = vi.mocked(fetch).mock.calls.find(([, i]) => i?.method === 'POST');
        expect(JSON.parse(String(sent?.[1]?.body))).toMatchObject({ kind: 'owner_action', params: { scopeId: 's1', ...params } });
      });
      const keep = screen.queryByRole('button', { name: 'Keep' });
      if (keep) fireEvent.click(keep);
    }
    // Shared login off: nothing offers to turn it on.
    expect(await page('/orgs/org_a/scopes/s1', { ...unread, scope: { ...scope, allowShared: false } })).not.toMatch(/shared login/iu);
    // "Try again." reads the page again.
    setUp({ ...unread, unread: false });
    fireEvent.click(screen.getByRole('button', { name: 'Try again.' }));
    expect(await screen.findByRole('heading', { name: 'Google clients' })).toBeTruthy();
    expect(document.querySelector('main')!.textContent).not.toContain('Couldn’t read how users sign in');
  });

  it('a change of its sign-in methods reads Email only, never "off"', async () => {
    const text = await page('/actions/act_999999999999', { methods: 'google,email', changes: { loginMethods: 'email' } });
    expect(text).toContain('td: Email login\ntd: on (Google and email)\ntd: Email only');
    expect(text).not.toContain('off (Google only)');
  });
});

describe('a client is named by its provider', () => {
  const NAMES: [string, string, string][] = [
    ['email', 'Journear’s email sign-in', 'Journear’s email client'],
    ['google', 'Google sign-in', 'the Google client'],
    ['passkey', 'Journear’s passkey sign-in', 'Journear’s passkey client'],
    ['other-kind', 'other-kind', 'the client other-kind'],
  ];
  it.each(NAMES)('%s: in the list, in a waiting change and on the review page', async (provider, listed, named) => {
    const change = { kind: 'AddClient', provider, aud: 'aud-1' };
    await page('/orgs/org_a/scopes/s1', { methods: 'email', scopeEmailOnly: true, scope: { clients: [{ provider, aud: 'aud-1' }], pending: [{ id: 4, change, unlockAt: 5, executable: true }] } });
    expect([...document.querySelectorAll('main li')].map((li) => li.textContent)).toContain(`${listed} aud-1`);
    expect(screen.getByText(`Add ${named} aud-1`)).toBeTruthy();
    cleanup();
    routes['/api/actions/act_999999999999'] = { id: 'act_999999999999', kind: 'owner_action', status: 'pending', decoded: { scopeId: 's1', actionNonce: 3, method: 'cancel_change', changeId: 4, change }, expiresAt: Date.now() + 60_000 };
    window.history.replaceState(null, '', '/actions/act_999999999999');
    render(
      <ConsoleRouter>
        <App />
      </ConsoleRouter>,
    );
    await screen.findByRole('button', { name: 'Confirm with Google' });
    expect(document.querySelector('main')!.textContent).toContain(`Add ${named} aud-1`);
  });
});

it('the sign-in page says that Google is for the console, not for the partner’s users', async () => {
  window.history.replaceState(null, '', '/');
  vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'Sign in again' } }), { status: 401, headers: { 'content-type': 'application/json' } }));
  const { findAllByText } = render(
    <ConsoleRouter>
      <App />
    </ConsoleRouter>,
  );
  expect(await findAllByText('You use Google to sign in here. Your users don’t have to.')).toHaveLength(1);
});

describe('before the last Google sign-in goes, the server’s one warning is shown', () => {
  const STOPS = 'This stops all sign-in, email too.';
  const LOCKS = 'People who use Google to sign in will be locked out. Turning it back on can take 24 hours.';
  const CASES: [string, unknown, string | null][] = [
    ['all sign-in stops', 'stops_all_sign_in', STOPS],
    ['Google users are locked out', 'locks_out_google_users', LOCKS],
    ['nothing to warn of', null, null],
    ['an older server', undefined, null],
    ['a value this page doesn’t know', 'something_else', null],
  ];
  const only = (want: string | null) => {
    const text = document.querySelector('main')!.textContent ?? '';
    for (const w of [STOPS, LOCKS]) expect(text.includes(w), w).toBe(w === want);
  };

  it.each([
    ...CASES.map(([n, w, text]) => [`${n}, for the client`, { client: w }, [text, null, null]]),
    ...CASES.map(([n, w, text]) => [`${n}, for shared login`, { shared: w }, [null, null, text]]),
  ] as [string, { client?: unknown; shared?: unknown }, (string | null)[]][])('wallet settings, once Remove or Turn off is clicked, never in the way: %s', async (_n, w, want) => {
    const clients = [{ provider: 'google', aud: GOOGLE, ...(w.client === undefined ? {} : { googleRemovalWarning: w.client }) }, both.clients[1]];
    await page('/orgs/org_a/scopes/s1', { methods: 'google,email', scope: { ...both, clients, ...(w.shared === undefined ? {} : { sharedLoginRemovalWarning: w.shared }) } });
    only(null);
    // The Google client, then our email client, then shared login: each has its own warning.
    const steps: [() => HTMLElement, string, string | null][] = [
      [() => screen.getAllByRole('button', { name: 'Remove' })[0]!, 'Remove at once (confirm with Google)', want[0]!],
      [() => screen.getAllByRole('button', { name: 'Remove' })[1]!, 'Remove at once (confirm with Google)', want[1]!],
      [() => screen.getByRole('button', { name: 'Turn shared login off' }), 'Turn it off at once (confirm with Google)', want[2]!],
    ];
    for (const [open, confirm, text] of steps) {
      fireEvent.click(open());
      expect(screen.getByRole('button', { name: confirm })).toHaveProperty('disabled', false);
      only(text);
      fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    }
  });

  it.each(CASES)('the review page: %s', async (_n, warning, want) => {
    for (const decoded of [{ method: 'remove_client', provider: 'google', aud: GOOGLE }, { method: 'disable_shared_login' }]) {
      cleanup();
      setUp({ methods: 'google,email' });
      routes['/api/actions/act_999999999999'] = { id: 'act_999999999999', kind: 'owner_action', status: 'pending', decoded: { scopeId: 's1', actionNonce: 3, immediate: true, ...decoded, ...(warning === undefined ? {} : { googleRemovalWarning: warning }) }, expiresAt: Date.now() + 60_000 };
      window.history.replaceState(null, '', '/actions/act_999999999999');
      render(
        <ConsoleRouter>
          <App />
        </ConsoleRouter>,
      );
      expect(await screen.findByRole('button', { name: 'Confirm with Google' })).toHaveProperty('disabled', false);
      only(want);
    }
  });
});

it('the long buttons of the wallet settings may take a second line on a phone', async () => {
  await page('/orgs/org_a/scopes/s1', { methods: 'google,email', scope: { ...both, allowShared: false }, drift: true });
  for (const name of [/^Propose: set the on-chain owners/u, /^Propose turning shared login on/u, /^Propose adding the client/u]) expect(screen.getByRole('button', { name }).className).toContain('btn-wrap');
});
