// The partner SPA's write paths (batch C10), in happy-dom with the console's API answered at `fetch`: a fresh sign-in
// built on the server, reviewed on `/actions/:id` (an IDN origin flagged, the policy's consent preview as users see it)
// and confirmed with Google; immediate writes behind a second click; a frozen org's controls; the emailed cancel pages
// (the token from the fragment, gone from the address bar, sent only in a POST after a click; a second confirm told
// it's no longer pending); the AddClient PII warning; the email sharing setting (D411) through the settings action; the
// Users tab only when the server has it on, an email only as shared ("Not shared" otherwise), each app's in a detail;
// a Hana Home name likewise (D714), as text only.
import { validateAutoApprovePolicy } from '@hana-id/core/policy';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConsoleRouter } from '../src/router.tsx';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { policyJson } from '../../../../packages/core/test/policy-fixtures.ts';
import { nav, resetSession } from '../src/api.ts';
import { App } from '../src/App.tsx';
import { ERROR_TEXT, explain } from '../src/messages.ts';

type Answer = { status?: number; body: unknown };
let routes: Record<string, Answer | ((init?: RequestInit) => Answer)>;
let calls: { url: string; init?: RequestInit }[];

// The consent preview is a chunk of its own, loaded the first time a preview is drawn (src/pages/Consent.tsx, `lazy`).
// Here that first load is Vite transforming its graph (the popup's renderConsent and decoders, the popup's stylesheet):
// about 0.2 s on a quiet machine, 0.6–0.8 s at a load average near 30, all inside the policy editor test's 1 s wait for
// the preview, which it outran once under pnpm verify (D944). Loaded once before the tests, so that wait times the
// check and the drawing, its subject.
beforeAll(async () => {
  await import('../src/pages/ConsentView.tsx');
});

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

function at(url: string) {
  window.history.replaceState(null, '', url);
  return render(
    <ConsoleRouter>
      <App />
    </ConsoleRouter>,
  );
}

const ME = { user: { id: 'usr_a', email: 'me@partner.example' }, memberships: [{ orgId: 'org_a', orgName: 'Acme', status: 'active', role: 'owner' }], features: { users: false } };
const org = (role = 'owner', status = 'active') => ({ org: { id: 'org_a', name: 'Acme', status }, role });
const APP = {
  id: 'app_1', name: 'Wallet', scopeId: 's1', environment: 'live', suspendedBy: 0, deleted: false, activeOrigins: 1, pendingChanges: 0, createdAt: 0, orgId: 'org_a', originsVersion: 3, settingsVersion: 5,
  origins: [{ origin: 'https://app.partner.example', display: 'https://app.partner.example', idn: false, activeFrom: 0 }],
  settings: { persistence: 'session', sessionTtlMs: 43_200_000, idleTtlMs: 1_800_000, googleWebClientId: null, rawSign: 'off', policy: null },
  changes: [],
  keys: [{ id: 'key_1', prefix: 'pk_live_', key: 'pk_live_abc', createdBy: 'hana', createdAt: 0 }],
};
const bodyOf = (url: string) => JSON.parse(String(calls.find((c) => c.url === url && c.init?.method === 'POST')!.init!.body)) as Record<string, unknown>;
const headerOf = (url: string, h: string) => new Headers(calls.find((c) => c.url === url && c.init?.method === 'POST')!.init!.headers).get(h);

/** The app's scope as the scope route answers it; `mine`: the signed-in member is an on-chain owner. */
const scopeAnswer = (mine: boolean, owners: unknown[] = [{ kind: 'member', userId: 'usr_b', email: 'boss@partner.example', orgOwner: true }]) => ({
  scope: { id: 's1', actionNonce: 1, allowShared: true, clients: [], owners: mine ? [{ kind: 'member', userId: 'usr_a', email: 'me@partner.example', orgOwner: true }, ...owners] : owners, pending: [] },
  drift: { hasDrift: !mine, missingOnChain: mine ? [] : [{ userId: 'usr_a', email: 'me@partner.example' }], notOrgOwners: [], unknownOnChain: 0 },
  youAreOnChainOwner: mine,
});

function signedIn(role = 'owner', status = 'active', onChain = true) {
  routes['/api/me'] = { body: ME };
  routes['/api/orgs/org_a'] = { body: org(role, status) };
  routes['/api/orgs/org_a/apps/app_1'] = { body: { app: APP } };
  routes['/api/orgs/org_a/scopes/s1'] = { body: scopeAnswer(onChain) };
}

describe('a fresh sign-in, end to end in the SPA', () => {
  it('adding an origin: built on the server, reviewed with its IDN flag, confirmed with Google', async () => {
    signedIn();
    const assign = vi.spyOn(nav, 'assign').mockImplementation(() => {});
    const decoded = { appId: 'app_1', appName: 'Wallet', add: [{ origin: 'https://xn--bcher-kva.example', display: 'https://bücher.example', idn: true }], remove: [] };
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_111111111111', kind: 'origin.add', decoded, expiresAt: Date.now() + 300_000 } };
    routes['/api/actions/act_111111111111'] = { body: { id: 'act_111111111111', kind: 'origin.add', status: 'pending', decoded, expiresAt: Date.now() + 300_000 } };
    routes['/api/actions/act_111111111111/google'] = { body: { startUrl: 'https://console-auth.test/start?f=xyz' } };
    at('/orgs/org_a/apps/app_1/origins');
    fireEvent.change(await screen.findByPlaceholderText('https://app.example.com'), { target: { value: 'https://bücher.example' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Review and confirm with Google' })[0]!);
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_111111111111'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'origin.add', params: { appId: 'app_1', add: ['https://bücher.example'] }, returnTo: { page: 'origins', appId: 'app_1' } });
    expect(headerOf('/api/orgs/org_a/actions', 'x-hana-console')).toBe('1');
    expect(await screen.findByText('Add web addresses')).toBeTruthy();
    expect(screen.getByText('IDN')).toBeTruthy();
    expect(screen.getByText('https://xn--bcher-kva.example')).toBeTruthy();
    expect(screen.getByText(/international letters \(an internationalised, punycode name\)/u)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm with Google' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://console-auth.test/start?f=xyz'));
  });

  it('email sharing (D411): shown as off when the API omits it; the choice cards send identityEmail in the settings action, and only when changed', async () => {
    signedIn();
    vi.spyOn(nav, 'assign').mockImplementation(() => {});
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_555555555555', kind: 'app.settings', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/sessions');
    const group = await screen.findByRole('group', { name: 'Email sharing' });
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => [r.value, r.checked])).toEqual([
      ['off', true],
      ['on_request', false],
      ['at_login', false],
    ]);
    // Each choice says what it does.
    expect(within(group).getByText(/when your app calls requestEmailSharing\(\)/u)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull(); // nothing changed yet
    fireEvent.click(within(group).getByRole('radio', { name: /^At first login/u }));
    const submit = within(screen.getByRole('region', { name: 'Unsaved changes' })).getByRole('button', { name: 'Review and confirm with Google' });
    fireEvent.click(submit);
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_555555555555'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'app.settings', params: { appId: 'app_1', identityEmail: 'at_login' }, returnTo: { page: 'sessions', appId: 'app_1' } });
  });

  it('email sharing: the current value comes from settings.identityEmail; the review page names the change', async () => {
    signedIn();
    routes['/api/orgs/org_a/apps/app_1'] = { body: { app: { ...APP, settings: { ...APP.settings, identityEmail: 'on_request' } } } };
    at('/orgs/org_a/apps/app_1/sessions');
    const group = await screen.findByRole('group', { name: 'Email sharing' });
    expect((within(group).getByRole('radio', { name: /^When the app asks/u }) as HTMLInputElement).checked).toBe(true);
    cleanup();
    routes['/api/actions/act_666666666666'] = { body: { id: 'act_666666666666', kind: 'app.settings', status: 'pending', decoded: { appId: 'app_1', appName: 'Wallet', from: { identityEmail: 'on_request' }, changes: { identityEmail: 'off' } }, expiresAt: Date.now() + 300_000 } };
    at('/actions/act_666666666666');
    expect(await screen.findByRole('cell', { name: 'Email sharing' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'off' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'when the app asks' })).toBeTruthy();
  });

  it('the outcome page: a refused confirmation says why, and no confirm button is left', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/actions/act_222222222222'] = { body: { id: 'act_222222222222', kind: 'member.remove', status: 'failed', decoded: { userId: 'usr_b', email: 'b@partner.example' }, expiresAt: 0, outcome: { status: 'failed', code: 'sub_mismatch' } } };
    at('/actions/act_222222222222');
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('another Google account'));
    expect(screen.queryByRole('button', { name: 'Confirm with Google' })).toBeNull();
  });

  it('D954: refused after the sign-in as not an on-chain owner, in plain words', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/actions/act_333333333333'] = { body: { id: 'act_333333333333', kind: 'origin.add', status: 'failed', decoded: { appId: 'app_1', appName: 'Wallet', add: [], remove: [] }, expiresAt: 0, outcome: { status: 'failed', code: 'not_owner', message: 'The step-up token is not from an on-chain owner of scope s1' } } };
    at('/actions/act_333333333333');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Your Google account isn’t an on-chain owner of these wallet settings (an account allowed to change them). Nothing was changed. The wallet settings page lists who can.');
    expect(alert.textContent).not.toContain('scope s1');
  });

  it('the policy editor checks the policy, shows the consent screen as users see it, then proposes it', async () => {
    signedIn();
    const v = validateAutoApprovePolicy(policyJson());
    if (!v.ok) throw new Error('fixture');
    const policy = JSON.parse(JSON.stringify(v.policy)) as unknown;
    routes['/api/orgs/org_a/apps/app_1/policy/check'] = { body: { policyId: 'a'.repeat(64), label: 'Swaps on Example', policy } };
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_333333333333', kind: 'policy.set', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/apps/app_1/signing');
    fireEvent.change(await screen.findByLabelText(/Policy \(JSON/u), { target: { value: JSON.stringify(policyJson()) } });
    fireEvent.click(screen.getByRole('button', { name: 'Check and preview' }));
    // The consent screen is drawn in the preview's shadow root, with the popup's stylesheet (D899).
    const consent = await waitFor(() => {
      const root = (document.querySelector('.consent-preview .window-host') as HTMLElement | null)?.shadowRoot;
      expect(root?.textContent).toContain('Allow automatic approvals?');
      return root!;
    });
    expect(consent.textContent).toContain('“Swaps on Example”');
    // D1058: the console's build has no env constants, so the preview is the window with piece 5's switch off (today's
    // view, no "More details" fold) whatever an env's switch says; recorded in apps/console/README.md.
    expect(consent.querySelector('div.consent')?.classList.contains('consent-simple')).toBe(false);
    expect(consent.querySelector('details')).toBeNull();
    expect(consent.querySelector('.consent-frame .example-mark')?.textContent).toBe('Example: not a real request');
    expect(bodyOf('/api/orgs/org_a/apps/app_1/policy/check')).toEqual({ policy: policyJson() });
    fireEvent.click(screen.getByRole('button', { name: /Propose this policy/u }));
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_333333333333'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'policy.set', params: { appId: 'app_1', policy }, returnTo: { page: 'signing', appId: 'app_1' } });
  });

  it('an invalid policy shows the validator’s problems and no preview', async () => {
    signedIn();
    routes['/api/orgs/org_a/apps/app_1/policy/check'] = { status: 400, body: { error: { code: 'policy_invalid', message: 'label: required; v: must be 1' }, problems: ['label: required', 'v: must be 1'] } };
    at('/orgs/org_a/apps/app_1/signing');
    fireEvent.change(await screen.findByLabelText(/Policy \(JSON/u), { target: { value: '{"v":2}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check and preview' }));
    const alert = await screen.findByRole('alert');
    // Plain words, each problem on its own line, and the code for support.
    expect(alert.textContent).toContain('The policy has problems');
    expect(within(alert).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['label: required', 'v: must be 1']);
    expect(alert.textContent).toContain('policy_invalid');
    expect(document.querySelector('.consent-preview')).toBeNull();
  });
});

describe('an app that shares a wallet (D915)', () => {
  const shared = (extra: Record<string, unknown> = {}) => ({ ...APP, sharedScope: true, createdByKind: 'hana', sharedWallet: true, ...extra });

  it('Signing shows that auto-approve is off and no policy editor, even for an on-chain owner; raw signing is unchanged', async () => {
    signedIn();
    routes['/api/orgs/org_a/apps/app_1'] = { body: { app: shared() } };
    at('/orgs/org_a/apps/app_1/signing');
    expect(await screen.findByText(/Auto-approve is off for apps that share a wallet\. This app uses the same wallet as other apps/u)).toBeTruthy();
    expect(screen.queryByLabelText(/Policy \(JSON/u)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check and preview' })).toBeNull();
    // Raw signing waits for the scope's on-chain owners to be read, as before.
    expect(await screen.findByRole('button', { name: /Turn raw signing on/u })).toBeTruthy();
    expect(screen.queryByLabelText(/Policy \(JSON/u)).toBeNull();
  });

  it('a platform-created app on an unmarked scope gets the same; a policy found there can still be removed', async () => {
    signedIn();
    routes['/api/orgs/org_a/apps/app_1'] = { body: { app: shared({ sharedScope: false, createdByKind: 'platform', settings: { ...APP.settings, policy: { policyId: 'p'.repeat(64), label: 'Found', json: {} } } }) } };
    at('/orgs/org_a/apps/app_1/signing');
    expect(await screen.findByText(/Auto-approve is off for apps that share a wallet/u)).toBeTruthy();
    expect(screen.queryByLabelText(/Policy \(JSON/u)).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove the policy' })).toBeTruthy();
  });

  it('the overview says it is off and doesn’t suggest a policy; an app that doesn’t share one still does', async () => {
    signedIn();
    routes['/api/orgs/org_a/apps/app_1'] = { body: { app: shared() } };
    at('/orgs/org_a/apps/app_1');
    expect(await screen.findByText('Off for apps that share a wallet: users approve every request')).toBeTruthy();
    expect(screen.queryByText(/an auto-approve policy \(/u)).toBeNull();
    cleanup();
    routes['/api/orgs/org_a/apps/app_1'] = { body: { app: { ...APP, sharedScope: false, createdByKind: 'hana', sharedWallet: false } } };
    at('/orgs/org_a/apps/app_1');
    expect(await screen.findByText('None: users approve every request')).toBeTruthy();
    expect(screen.getByText(/an auto-approve policy \(/u)).toBeTruthy();
    cleanup();
    at('/orgs/org_a/apps/app_1/signing');
    expect(await screen.findByLabelText(/Policy \(JSON/u)).toBeTruthy();
  });
});

describe('immediate writes', () => {
  it('a key revoke needs a second click, then posts with the CSRF header', async () => {
    signedIn();
    routes['/api/orgs/org_a/apps/app_1/keys/key_1/revoke'] = { body: {} };
    at('/orgs/org_a/apps/app_1/keys');
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(calls.some((c) => c.url.endsWith('/revoke'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Revoke the last key/u }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/orgs/org_a/apps/app_1/keys/key_1/revoke')).toBe(true));
    expect(headerOf('/api/orgs/org_a/apps/app_1/keys/key_1/revoke', 'x-hana-console')).toBe('1');
  });

  it('the logo goes as a raw octet-stream body at the settings version', async () => {
    signedIn();
    routes['/api/orgs/org_a/apps/app_1/logo?expectedVersion=5'] = { body: { logoUrl: 'https://files.test/logos/app_1/x.png', version: 6 } };
    at('/orgs/org_a/apps/app_1/branding');
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' });
    fireEvent.change(await screen.findByLabelText('Logo file'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload the logo' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/orgs/org_a/apps/app_1/logo?expectedVersion=5')).toBe(true));
    expect(headerOf('/api/orgs/org_a/apps/app_1/logo?expectedVersion=5', 'content-type')).toBe('application/octet-stream');
    expect(headerOf('/api/orgs/org_a/apps/app_1/logo?expectedVersion=5', 'x-hana-console')).toBe('1');
  });

  it('a frozen org: only the kill switches are offered (revoke, suspend, remove an origin), no add, no create', async () => {
    signedIn('owner', 'frozen');
    const names: (string | null)[] = [];
    for (const section of ['', '/origins', '/keys', '/sessions', '/signing', '/branding', '/suspend']) {
      at(`/orgs/org_a/apps/app_1${section}`);
      await screen.findAllByText('pk_live_abc');
      names.push(...screen.getAllByRole('button').map((b) => b.textContent));
      cleanup();
    }
    expect(names).toEqual(expect.arrayContaining(['Revoke', 'Suspend the app', 'Remove']));
    for (const n of ['Create a key', 'Rotate', 'Review and confirm with Google', 'Check and preview', 'Save the name', 'Upload the logo']) expect(names, n).not.toContain(n);
  });
});

describe('changes that need an on-chain owner of the scope (Origins, Signing)', () => {
  const sections = async (path: string) => {
    at(`/orgs/org_a/apps/app_1${path}`);
    await screen.findAllByText('pk_live_abc');
  };
  const scopeReads = () => calls.filter((c) => c.url === '/api/orgs/org_a/scopes/s1').length;

  it('an on-chain owner gets the add form, the policy editor and the raw signing switch', async () => {
    signedIn();
    await sections('/origins');
    expect(await screen.findByPlaceholderText('https://app.example.com')).toBeTruthy();
    expect(screen.queryByText(/Only an on-chain owner/u)).toBeNull();
    cleanup();
    await sections('/signing');
    expect(await screen.findByLabelText(/Policy \(JSON/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Turn raw signing on/u })).toBeTruthy();
    // One scope read for the page, shared by both panels.
    expect(scopeReads()).toBe(2);
  });

  // D954: what you can't do, why in plain words, and what to do next; the form is never offered.
  const TERM = 'Only an on-chain owner (an account allowed to change this app’s wallet settings) can';
  const noteOf = async (cant: string) => (await screen.findByText(new RegExp(`^${cant}\\.`, 'u'))).textContent;

  it('(a) another owner here is an on-chain owner: name them, and the wallet settings page; the kill switches stay', async () => {
    signedIn('owner', 'active', false);
    routes['/api/orgs/org_a/apps/app_1'] = { body: { app: { ...APP, settings: { ...APP.settings, policy: { policyId: 'p'.repeat(64), label: 'Swaps', json: {} } } } } };
    await sections('/origins');
    expect(await noteOf('You can’t add web addresses here')).toBe(
      `You can’t add web addresses here. ${TERM}, and your Google account isn’t one. Ask boss@partner.example to add them, or to make you an on-chain owner on the wallet settings page; after a waiting period, any owner (you too) clicks Execute on that page.`,
    );
    expect(screen.getByRole('link', { name: 'wallet settings page' }).getAttribute('href')).toBe('/orgs/org_a/scopes/s1');
    expect(screen.queryByPlaceholderText('https://app.example.com')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review and confirm with Google' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
    cleanup();
    await sections('/signing');
    expect(await noteOf('You can’t set a policy here')).toBe(
      `You can’t set a policy here. ${TERM}, and your Google account isn’t one. Ask boss@partner.example to set it, or to make you an on-chain owner on the wallet settings page; after a waiting period, any owner (you too) clicks Execute on that page.`,
    );
    expect(await noteOf('You can’t turn raw signing on here')).toContain('Ask boss@partner.example to turn it on, or to make you an on-chain owner');
    for (const absent of ['Check and preview', 'Turn raw signing on (confirm with Google)']) expect(screen.queryByRole('button', { name: absent })).toBeNull();
    expect(screen.queryByLabelText(/Policy \(JSON/u)).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove the policy' })).toBeTruthy();
    // Nothing was built or sent.
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
  });

  it('(a) with two such owners: either of them', async () => {
    signedIn('owner', 'active', false);
    routes['/api/orgs/org_a/scopes/s1'] = { body: scopeAnswer(false, [{ kind: 'member', userId: 'usr_b', email: 'boss@partner.example', orgOwner: true }, { kind: 'member', userId: 'usr_c', email: 'cto@partner.example', orgOwner: true }, { kind: 'near', accountId: 'hana-smoke.testnet' }]) };
    await sections('/origins');
    expect(await noteOf('You can’t add web addresses here')).toContain('Ask boss@partner.example or cto@partner.example to add them');
  });

  it('(b) only a NEAR account is an on-chain owner: Journear adds web addresses after the delay; for a policy or raw signing, only "contact Journear"', async () => {
    signedIn('owner', 'active', false);
    routes['/api/orgs/org_a/scopes/s1'] = { body: scopeAnswer(false, [{ kind: 'near', accountId: 'hana-id-admin-dev1.testnet' }]) };
    await sections('/origins');
    expect(await noteOf('You can’t add web addresses here')).toBe(
      `You can’t add web addresses here. ${TERM}, and no owner of your organisation is one: this app’s on-chain owner is the NEAR account hana-id-admin-dev1.testnet. For now, contact Journear with the web addresses you need: Journear adds them for this app, and they become active after the security delay (up to 24 hours).`,
    );
    expect(screen.queryByText(/ask Journear to add you/u)).toBeNull();
    expect(screen.queryByPlaceholderText('https://app.example.com')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review and confirm with Google' })).toBeNull();
    cleanup();
    await sections('/signing');
    expect(await noteOf('You can’t set a policy here')).toBe(
      `You can’t set a policy here. ${TERM}, and no owner of your organisation is one: this app’s on-chain owner is the NEAR account hana-id-admin-dev1.testnet. For now, contact Journear about it.`,
    );
    expect(await noteOf('You can’t turn raw signing on here')).toBe(
      `You can’t turn raw signing on here. ${TERM}, and no owner of your organisation is one: this app’s on-chain owner is the NEAR account hana-id-admin-dev1.testnet. For now, contact Journear about it.`,
    );
    expect(screen.queryByText(/Journear proposes|Journear turns raw signing on/u)).toBeNull();
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
  });

  it('while the owners are read: a plain loading line, never the form', async () => {
    signedIn('owner', 'active', false);
    const answered = vi.mocked(globalThis.fetch).getMockImplementation()!;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => (String(input instanceof Request ? input.url : input).endsWith('/api/orgs/org_a/scopes/s1') ? new Promise<Response>(() => {}) : answered(input, init)));
    await sections('/origins');
    expect(await screen.findByText('Checking who can change this app’s wallet settings…')).toBeTruthy();
    expect(screen.queryByPlaceholderText('https://app.example.com')).toBeNull();
  });

  it('a refusal anyway (not_owner): the console’s text says it once, the server’s detail says what to do, “contact Journear” once', async () => {
    signedIn();
    routes['/api/orgs/org_a/actions'] = { status: 403, body: { error: { code: 'not_owner', message: 'The wallet settings page lists who can do this; if none of them is an owner of your organisation, contact Journear.' } } };
    await sections('/origins');
    fireEvent.change(await screen.findByPlaceholderText('https://app.example.com'), { target: { value: 'https://new.partner.example' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Review and confirm with Google' })[0]!);
    const note = await screen.findByText(/^Your Google account isn’t an on-chain owner of these wallet settings/u);
    const box = note.closest('[role="alert"]') ?? note.parentElement!.parentElement!;
    expect(box.textContent).toContain('Your Google account isn’t an on-chain owner of these wallet settings (an account allowed to change them), so it can’t confirm this. Ask an on-chain owner.');
    expect(box.textContent).toContain('The wallet settings page lists who can do this; if none of them is an owner of your organisation, contact Journear.');
    expect(box.textContent!.match(/contact Journear/gu)).toHaveLength(1);
  });

  it('no web addresses yet: the empty list points at the note below', async () => {
    signedIn('owner', 'active', false);
    routes['/api/orgs/org_a/apps/app_1'] = { body: { app: { ...APP, origins: [] } } };
    await sections('/origins');
    expect(await screen.findByText(/^The note under “Add web addresses” below says who can add the web address your app runs on\./u)).toBeTruthy();
  });

  it('(b) on-chain owners outside the organisation, or here but not owners: each named, and Journear', async () => {
    signedIn('owner', 'active', false);
    routes['/api/orgs/org_a/scopes/s1'] = { body: scopeAnswer(false, [{ kind: 'near', accountId: 'hana-smoke.testnet' }, { kind: 'other_google' }, { kind: 'member', userId: 'usr_v', email: 'viewer@partner.example', orgOwner: false }]) };
    await sections('/origins');
    const note = await noteOf('You can’t add web addresses here');
    expect(note).toContain('this app’s on-chain owners are the NEAR account hana-smoke.testnet, a Google account outside your organisation, viewer@partner.example (not an owner in the console).');
    expect(note).toContain('For now, contact Journear with the web addresses you need');
  });

  it('a viewer reads no scope and gets the viewer line; NEAR down shows the error with a retry, never the form', async () => {
    signedIn('viewer');
    await sections('/origins');
    expect(screen.getByText('Only owners can add or remove web addresses.')).toBeTruthy();
    cleanup();
    await sections('/signing');
    expect(screen.getByText('Only owners can set or remove the policy.')).toBeTruthy();
    expect(scopeReads()).toBe(0);
    cleanup();
    signedIn();
    routes['/api/orgs/org_a/scopes/s1'] = { status: 503, body: { error: { code: 'near_unavailable', message: 'NEAR RPC is unavailable: try again' } } };
    await sections('/origins');
    expect(await screen.findByRole('button', { name: /Try again|Retry/u })).toBeTruthy();
    expect(screen.queryByPlaceholderText('https://app.example.com')).toBeNull();
  });
});

describe('the emailed cancel pages', () => {
  it('/cancel/:id#t=: the token leaves the address bar, nothing is sent until the click, then only in the POST body', async () => {
    const token = 'K'.repeat(43);
    routes['/api/cancel'] = { body: { id: 'gc_1', status: 'cancelled' } };
    at(`/cancel/gc_1#t=${token}`);
    const button = await screen.findByRole('button', { name: 'Cancel this change' });
    expect(window.location.hash).toBe('');
    expect(calls).toEqual([]);
    fireEvent.click(button);
    expect(await screen.findByRole('status')).toHaveProperty('textContent', expect.stringContaining('Cancelled'));
    expect(bodyOf('/api/cancel')).toEqual({ changeId: 'gc_1', token });
    expect(headerOf('/api/cancel', 'x-hana-console')).toBe('1');
    expect(calls.every((c) => !c.url.includes(token))).toBe(true);
  });

  it('/cancel/lc_…: a change to request labels (D894) gets its own words and posts the same way; opening it sends nothing', async () => {
    const token = 'L'.repeat(43);
    routes['/api/cancel'] = { body: { id: 'lc_1', labelId: 'pl_1', state: 'cancelled' } };
    at(`/cancel/lc_1#t=${token}`);
    const button = await screen.findByRole('button', { name: 'Cancel this change to request labels' });
    expect(screen.getByText(/request labels announced in the email/u)).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.click(button);
    await screen.findByRole('status');
    expect(bodyOf('/api/cancel')).toEqual({ changeId: 'lc_1', token });
  });

  it('a used link (single use) or a wrong one says so', async () => {
    routes['/api/cancel'] = { status: 409, body: { error: { code: 'not_pending', message: 'x' } } };
    at(`/cancel/gc_1#t=${'K'.repeat(43)}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel this change' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Nothing to cancel any more'));
  });

  it('/cancel-owner/:grantId#t= posts the grant cancel; a link without a token sends nothing', async () => {
    const token = 'G'.repeat(43);
    routes['/api/owner-grants/cancel'] = { body: {} };
    at(`/cancel-owner/og_1#t=${token}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel this new owner' }));
    await screen.findByRole('status');
    expect(bodyOf('/api/owner-grants/cancel')).toEqual({ grantId: 'og_1', token });
    cleanup();
    calls = [];
    at('/cancel-owner/og_1');
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('incomplete'));
    expect(screen.queryByRole('button')).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe('the scope page', () => {
  const SCOPE = {
    scope: { id: 's1', actionNonce: 4, allowShared: true, clients: [], owners: [{ kind: 'member', userId: 'usr_a', email: 'me@partner.example', orgOwner: true }, { kind: 'other_google' }], pending: [] },
    drift: { hasDrift: true, missingOnChain: [], notOrgOwners: [], unknownOnChain: 1 },
    youAreOnChainOwner: true,
  };

  it('D954: an owner who isn’t an on-chain owner is told why and what to do: (a) whom to ask, (b) Journear', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org() };
    routes['/api/orgs/org_a/scopes/s1'] = { body: scopeAnswer(false) };
    at('/orgs/org_a/scopes/s1');
    expect((await screen.findByText(/^You can’t make changes on this page/u)).textContent).toBe(
      'You can’t make changes on this page: only the on-chain owners below (the accounts allowed to change these wallet settings) can, and your Google account isn’t one. Ask boss@partner.example to add you with “Propose: set the on-chain owners to your organisation’s owners”; after a waiting period, any owner, you too, clicks Execute under “Changes waiting to take effect”.',
    );
    expect(screen.queryByRole('button', { name: /Propose: set the on-chain owners/u })).toBeNull();
    cleanup();
    routes['/api/orgs/org_a/scopes/s1'] = { body: scopeAnswer(false, [{ kind: 'near', accountId: 'hana-id-admin-dev1.testnet' }]) };
    at('/orgs/org_a/scopes/s1');
    expect((await screen.findByText(/^You can’t make changes on this page/u)).textContent).toBe(
      'You can’t make changes on this page: only the on-chain owners below (the accounts allowed to change these wallet settings) can, and no owner of your organisation is one. For now, contact Journear about any change you need; Journear adds new web addresses for your apps.',
    );
    expect(screen.queryByRole('button', { name: /Propose/u })).toBeNull();
  });

  it('AddClient: the helper is a download link; the proof is sent only after the PII warning is accepted', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org() };
    routes['/api/orgs/org_a/scopes/s1'] = { body: SCOPE };
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_999999999999', kind: 'owner_action', decoded: {}, expiresAt: Date.now() + 300_000 } };
    at('/orgs/org_a/scopes/s1');
    expect(await screen.findByText('A Google account that isn’t a member of this organisation')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('123-abc.apps.googleusercontent.com'), { target: { value: '123-abc.apps.googleusercontent.com' } });
    const link = screen.getByRole('link', { name: 'Download the client-proof helper' });
    expect(link.getAttribute('href')).toBe('/api/orgs/org_a/scopes/s1/client-proof-helper?clientId=123-abc.apps.googleusercontent.com');
    expect(link.hasAttribute('download')).toBe(true);
    fireEvent.change(screen.getByLabelText(/Paste the token/u), { target: { value: 'a.b.c' } });
    const propose = screen.getByRole('button', { name: /Propose adding the client/u });
    expect(propose).toHaveProperty('disabled', true);
    expect(screen.getByRole('note').textContent).toMatch(/public on the NEAR blockchain/u);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(propose).toHaveProperty('disabled', false);
    fireEvent.click(propose);
    await waitFor(() => expect(window.location.pathname).toBe('/actions/act_999999999999'));
    expect(bodyOf('/api/orgs/org_a/actions')).toEqual({ kind: 'owner_action', params: { scopeId: 's1', method: 'propose_change', change: { kind: 'AddClient', aud: '123-abc.apps.googleusercontent.com', clientProof: 'a.b.c', piiWarningAccepted: true } }, returnTo: { page: 'scope' } });
  });

  it('a waiting change: one re-read when it unlocks on the server’s clock (the reader’s 3 h slow), then Execute (D713)', async () => {
    const real = Date.now.bind(Date);
    // The unlock is set when the page's read is answered (300 ms after it), not when the test starts: however long the
    // page takes to get that far, its first answer is still "not yet".
    let unlockAt = 0;
    let reads = 0;
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org() };
    routes['/api/orgs/org_a/scopes/s1'] = () => {
      reads++;
      if (reads === 1) unlockAt = real() + 300;
      return { body: { ...SCOPE, scope: { ...SCOPE.scope, pending: [{ id: 5, change: { kind: 'SetAllowShared', allow: true }, unlockAt, executable: real() >= unlockAt }] }, now: real() } };
    };
    vi.spyOn(Date, 'now').mockImplementation(() => real() - 3 * 3_600_000);
    at('/orgs/org_a/scopes/s1');
    expect(await screen.findByText('Turn shared login on')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Execute' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Execute' }, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText('Ready: any owner can click Execute')).toBeTruthy();
    expect(reads).toBe(2);
  });

  const STOPS_ALL = 'This stops all sign-in, email too.';
  const A = { provider: 'google', aud: '111-a.apps.googleusercontent.com' };
  const B = { provider: 'google', aud: '222-b.apps.googleusercontent.com' };
  const EMAIL = { provider: 'email', aud: 'email:s1' };
  const settings = async (allowShared: boolean, clients: { provider: string; aud: string }[]) => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org() };
    routes['/api/orgs/org_a/scopes/s1'] = { body: { ...SCOPE, scope: { ...SCOPE.scope, allowShared, clients } } };
    at('/orgs/org_a/scopes/s1');
    await screen.findByRole('heading', { name: 'Changes waiting to take effect' });
  };
  const removeOf = (aud: string) => within(screen.getByText(aud).closest('li')!).getByRole('button', { name: 'Remove' });

  it('warns before the click that takes the last Google sign-in away, and still lets it through', async () => {
    routes['/api/orgs/org_a/actions'] = { body: { id: 'act_888888888888', kind: 'owner_action', decoded: {}, expiresAt: Date.now() + 300_000 } };
    // Shared login off with only the email client left.
    await settings(true, [EMAIL]);
    expect(screen.queryByText(STOPS_ALL)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Turn shared login off' }));
    expect(screen.getByText(STOPS_ALL)).toBeTruthy();
    expect(calls.filter((c) => c.url.includes('/actions'))).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Turn it off at once (confirm with Google)' }));
    await waitFor(() => expect(bodyOf('/api/orgs/org_a/actions')).toMatchObject({ params: { scopeId: 's1', method: 'disable_shared_login' } }));
    cleanup();
    // The only Google client removed while shared login is off.
    await settings(false, [A, EMAIL]);
    fireEvent.click(removeOf(A.aud));
    expect(screen.getByText(STOPS_ALL)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove at once (confirm with Google)' })).toHaveProperty('disabled', false);
  });

  it('does not warn while Google sign-in is left, or when the email client is removed', async () => {
    const quiet = () => {
      expect(screen.getByRole('button', { name: /at once \(confirm with Google\)$/u })).toBeTruthy();
      expect(screen.queryByText(STOPS_ALL)).toBeNull();
      cleanup();
    };
    await settings(true, [A, EMAIL]);
    fireEvent.click(screen.getByRole('button', { name: 'Turn shared login off' }));
    quiet();
    await settings(true, [A, EMAIL]);
    fireEvent.click(removeOf(A.aud));
    quiet();
    await settings(false, [A, B, EMAIL]);
    fireEvent.click(removeOf(A.aud));
    quiet();
    await settings(false, [A, EMAIL]);
    fireEvent.click(removeOf(EMAIL.aud));
    quiet();
  });

  // D955: one name for the page, one plain word for a scope; the ID a labelled value; no "scope", "timelock",
  // "contract" or "nonce" in anything a partner reads here.
  const JARGON = /\bscopes?\b|timelock|contract|nonce|SetOwners|relayed/iu;
  const pageText = () => [...document.querySelectorAll('main')].map((m) => m.textContent).join(' ');

  it('D955: the wallet settings page: its title and header, the ID as a labelled value, the panels, in plain words', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org() };
    routes['/api/orgs/org_a/scopes/s1'] = { body: SCOPE };
    at('/orgs/org_a/scopes/s1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Wallet settings' })).toBeTruthy();
    expect(
      screen.getByText(
        'Settings shared by the apps that give each user the same wallet, kept on the NEAR blockchain: who can change them, which Google clients users sign in through, and changes waiting to take effect. A change made here waits a set period, during which any on-chain owner can cancel it; then any owner clicks Execute to make it take effect. A change marked “at once” takes effect straight away.',
      ),
    ).toBeTruthy();
    expect(await screen.findByText('A Google account that isn’t a member of this organisation')).toBeTruthy();
    const id = screen.getByText('s1', { selector: 'code' }).parentElement!;
    expect(id.textContent).toMatch(/^ID: s1 .*· read from the NEAR blockchain just now$/u);
    expect(screen.getByRole('button', { name: /wallet settings ID/u })).toBeTruthy();
    expect(screen.getByText('The Google accounts and NEAR accounts allowed to change these wallet settings.')).toBeTruthy();
    expect(screen.getByText('The on-chain owners differ from your organisation’s owners:')).toBeTruthy();
    expect(screen.getByText('Your own Google clients that users sign in through (and Journear’s email client, once added).')).toBeTruthy();
    expect(screen.getByText(/Adding it waits a set period first; then any owner clicks Execute below\./u)).toBeTruthy();
    expect(screen.getByText(/I understand the token becomes public on the NEAR blockchain/u)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Changes waiting to take effect' })).toBeTruthy();
    expect(pageText()).not.toMatch(JARGON);
    expect(document.title).not.toMatch(JARGON);
  });

  it('D955: a waiting and a ready change, each in plain words, with when it is ready', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org() };
    const now = Date.now();
    routes['/api/orgs/org_a/scopes/s1'] = {
      body: {
        ...SCOPE,
        scope: {
          ...SCOPE.scope,
          pending: [
            { id: 2, change: { kind: 'AddClient', provider: 'google', aud: '123-abc.apps.googleusercontent.com' }, unlockAt: now - 60_000, executable: true },
            { id: 3, change: { kind: 'SetOwners', owners: [{ kind: 'member', userId: 'usr_a', email: 'me@partner.example', orgOwner: true }, { kind: 'near', accountId: 'ops.testnet' }] }, unlockAt: now + 3_600_000, executable: false },
          ],
        },
        now,
      },
    };
    at('/orgs/org_a/scopes/s1');
    expect(await screen.findByText('Add the Google client 123-abc.apps.googleusercontent.com')).toBeTruthy();
    expect(screen.getByText('Set the on-chain owners to: me@partner.example; NEAR account ops.testnet')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Ready from' })).toBeTruthy();
    expect(screen.getByText('Ready: any owner can click Execute')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Execute' })).toHaveLength(1);
    expect(pageText()).not.toMatch(JARGON);
  });

  it('D955: a viewer, a frozen organisation and both notes for an owner who isn’t an on-chain owner say “wallet settings”, never “scope”', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org('viewer') };
    routes['/api/orgs/org_a/scopes/s1'] = { body: SCOPE };
    at('/orgs/org_a/scopes/s1');
    expect(await screen.findByText('You’re a viewer: only owners who are also on-chain owners can change these wallet settings.')).toBeTruthy();
    expect(pageText()).not.toMatch(JARGON);
    cleanup();
    routes['/api/orgs/org_a'] = { body: org('owner', 'frozen') };
    at('/orgs/org_a/scopes/s1');
    expect(await screen.findByText('Changes are paused while Journear has frozen the organisation.')).toBeTruthy();
    expect(pageText()).not.toMatch(JARGON);
    for (const owners of [undefined, [{ kind: 'near', accountId: 'hana-id-admin-dev1.testnet' }]]) {
      cleanup();
      routes['/api/orgs/org_a'] = { body: org() };
      routes['/api/orgs/org_a/scopes/s1'] = { body: scopeAnswer(false, owners) };
      at('/orgs/org_a/scopes/s1');
      await screen.findByText(/^You can’t make changes on this page/u);
      expect(pageText()).not.toMatch(JARGON);
    }
  });

  // D955: "set the on-chain owners to your organisation's owners" keeps every NEAR owner and is refused above 5.
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ userId: `usr_m${i}`, email: `m${i}@partner.example` }));
  const crowded = (missing: number, near = false) => {
    const a = scopeAnswer(false, [{ kind: 'member', userId: 'usr_b', email: 'boss@partner.example', orgOwner: true }, ...(near ? [{ kind: 'near', accountId: 'ops.testnet' }] : [])]);
    return { ...a, drift: { ...a.drift, missingOnChain: many(missing) } };
  };

  it('D955: more than 5 owners: the note says making you an on-chain owner is refused until there are fewer; 5 or fewer: no line', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org() };
    routes['/api/orgs/org_a/scopes/s1'] = { body: crowded(5) };
    at('/orgs/org_a/scopes/s1');
    expect((await screen.findByText(/^You can’t make changes on this page/u)).textContent).toBe(
      'You can’t make changes on this page: only the on-chain owners below (the accounts allowed to change these wallet settings) can, and your Google account isn’t one. Ask boss@partner.example to add you with “Propose: set the on-chain owners to your organisation’s owners”; after a waiting period, any owner, you too, clicks Execute under “Changes waiting to take effect”. There can be at most 5 on-chain owners, and your organisation has 6 owners, so making you one is refused until it has 5 or fewer.',
    );
    cleanup();
    routes['/api/orgs/org_a/scopes/s1'] = { body: crowded(4, true) };
    at('/orgs/org_a/scopes/s1');
    expect((await screen.findByText(/^You can’t make changes on this page/u)).textContent).toContain(
      'There can be at most 5 on-chain owners, and your organisation’s owners plus the NEAR accounts that are on-chain owners come to 6, so making you one is refused until there are fewer.',
    );
    cleanup();
    routes['/api/orgs/org_a/scopes/s1'] = { body: crowded(4) };
    at('/orgs/org_a/scopes/s1');
    expect((await screen.findByText(/^You can’t make changes on this page/u)).textContent).not.toContain('at most 5');
  });

  it('D955: an on-chain owner who can propose it sees the limit under the button (the button stays); 5 or fewer: no line', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org() };
    routes['/api/orgs/org_a/scopes/s1'] = { body: { ...SCOPE, drift: { ...SCOPE.drift, missingOnChain: many(5) } } };
    at('/orgs/org_a/scopes/s1');
    const button = await screen.findByRole('button', { name: /Propose: set the on-chain owners/u });
    expect(screen.getByText('There can be at most 5 on-chain owners, and that would make 6, so this is refused until your organisation has fewer owners.')).toBeTruthy();
    expect(button).toHaveProperty('disabled', false);
    expect(screen.queryByText(/making you one is refused/u)).toBeNull();
    cleanup();
    routes['/api/orgs/org_a/scopes/s1'] = { body: { ...SCOPE, scope: { ...SCOPE.scope, owners: [...SCOPE.scope.owners, { kind: 'near', accountId: 'ops.testnet' }] }, drift: { ...SCOPE.drift, missingOnChain: many(4) } } };
    at('/orgs/org_a/scopes/s1');
    expect(await screen.findByText('There can be at most 5 on-chain owners, and that would make 6, so this is refused until your organisation has fewer owners.')).toBeTruthy();
    cleanup();
    routes['/api/orgs/org_a/scopes/s1'] = { body: { ...SCOPE, drift: { ...SCOPE.drift, missingOnChain: many(4) } } };
    at('/orgs/org_a/scopes/s1');
    await screen.findByRole('button', { name: /Propose: set the on-chain owners/u });
    expect(screen.queryByText(/at most 5 on-chain owners/u)).toBeNull();
  });

  it('D955: Cancel says “at once”, as the header promises; Execute too early reads in plain words, not “timelocked”', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org() };
    const now = Date.now();
    routes['/api/orgs/org_a/scopes/s1'] = { body: { ...SCOPE, scope: { ...SCOPE.scope, clients: [{ provider: 'google', aud: '123-abc.apps.googleusercontent.com' }], pending: [{ id: 2, change: { kind: 'SetAllowShared', allow: true }, unlockAt: now - 1000, executable: true }] }, now } };
    routes['/api/orgs/org_a/scopes/s1/execute'] = { status: 409, body: { error: { code: 'conflict', message: 'change_locked: Change is still timelocked' } } };
    at('/orgs/org_a/scopes/s1');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Cancel it at once (confirm with Google)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn shared login off' }));
    expect(screen.getByText('Users can’t sign in through Journear’s shared clients to the apps sharing these wallet settings any more.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Execute' }));
    expect(await screen.findByText('This change isn’t ready yet. Try again in a minute.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/timelock|clashes/iu);
    expect(explain('conflict', 'change_locked: Change is still timelocked')).toEqual({ text: 'This change isn’t ready yet. Try again in a minute.', detail: undefined });
    // Only that upstream code: anything else keeps the console's text and the server's detail.
    expect(explain('conflict', 'last_client: The last client can’t be removed').text).toBe('That clashes with something already in place.');
  });

  it('D955: the same line under an app’s note, where the owners are read the same way', async () => {
    signedIn('owner', 'active', false);
    routes['/api/orgs/org_a/scopes/s1'] = { body: crowded(5) };
    at('/orgs/org_a/apps/app_1/origins');
    const note = await screen.findByText(/^You can’t add web addresses here\./u);
    expect(note.textContent).toContain('clicks Execute on that page. There can be at most 5 on-chain owners, and your organisation has 6 owners, so making you one is refused until it has 5 or fewer.');
    cleanup();
    routes['/api/orgs/org_a/scopes/s1'] = { body: crowded(4) };
    at('/orgs/org_a/apps/app_1/origins');
    expect((await screen.findByText(/^You can’t add web addresses here\./u)).textContent).not.toContain('at most 5');
  });

  it('owner drift offers the SetOwners proposal', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org() };
    routes['/api/orgs/org_a/scopes/s1'] = { body: SCOPE };
    at('/orgs/org_a/scopes/s1');
    expect(await screen.findByText(/aren’t members of this organisation/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: /set the on-chain owners/u })).toBeTruthy();
  });
});

describe('D955: the wallet settings page by one name, from every page that links to it or speaks of it', () => {
  it('Login & sessions links it by its name, for an owner and a viewer, and says “wallet settings”', async () => {
    signedIn();
    at('/orgs/org_a/apps/app_1/sessions');
    const line = await screen.findByText(/^The Google clients and on-chain owners of this app’s wallet settings are on the/u);
    expect(line.textContent).toBe('The Google clients and on-chain owners of this app’s wallet settings are on the wallet settings page.');
    expect(screen.getByRole('link', { name: 'wallet settings page' }).getAttribute('href')).toBe('/orgs/org_a/scopes/s1');
    expect(screen.getByText(/^Only when your wallet settings have several Google web clients:/u)).toBeTruthy();
    cleanup();
    signedIn('viewer');
    at('/orgs/org_a/apps/app_1/sessions');
    expect(await screen.findByRole('link', { name: 'wallet settings page' })).toBeTruthy();
  });

  it('Web addresses: the wait is “up to 24 hours”, true for your own and for Journear’s additions', async () => {
    signedIn();
    at('/orgs/org_a/apps/app_1/origins');
    expect(await screen.findByText('A new web address is announced by email to your organisation’s security contacts and becomes active after the security delay (up to 24 hours). Any owner can cancel it until then.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('production deployments');
    cleanup();
    routes['/api/actions/act_888888888888'] = { body: { id: 'act_888888888888', kind: 'origin.add', status: 'pending', decoded: { appId: 'app_1', appName: 'Wallet', add: [{ origin: 'https://new.partner.example', display: 'https://new.partner.example', idn: false }], remove: [] }, expiresAt: Date.now() + 60_000 } };
    at('/actions/act_888888888888');
    expect(await screen.findByText('Not at once. After you confirm, it is announced by email to your organisation’s security contacts and takes effect after the security delay (up to 24 hours). Any owner can cancel it until then, from the app’s page or the email.')).toBeTruthy();
  });

  it('the Apps list and a shared wallet’s overview say “wallet settings”, the ID a labelled value; the error texts too', async () => {
    signedIn();
    routes['/api/orgs/org_a/apps'] = { body: { apps: [APP] } };
    at('/orgs/org_a');
    expect(await screen.findByText('Each app has its own origins, keys and settings. Apps that share wallet settings give each user the same wallet.')).toBeTruthy();
    cleanup();
    routes['/api/orgs/org_a/apps/app_1'] = { body: { app: { ...APP, sharedScope: true, createdByKind: 'hana', sharedWallet: true } } };
    at('/orgs/org_a/apps/app_1');
    const shared = await screen.findByText(/^Shared: people get the same wallet/u);
    expect(shared.textContent).toBe('Shared: people get the same wallet on every app sharing these wallet settings (ID: s1). Auto-approve is off.');
    expect(ERROR_TEXT.scope_conflict).toBe('That clashes with the app’s wallet settings. Contact Journear.');
    expect(ERROR_TEXT.owner_nonce_mismatch).toBe('These wallet settings changed meanwhile. Reload the page and start again.');
    for (const [code, text] of Object.entries(ERROR_TEXT)) expect(text, code).not.toMatch(/\bscopes?\b|timelock|contract/iu);
  });

  const ownerAction = (id: string, decoded: Record<string, unknown>) => {
    routes['/api/me'] = { body: ME };
    routes[`/api/actions/${id}`] = { body: { id, kind: 'owner_action', status: 'pending', decoded, expiresAt: Date.now() + 60_000 } };
    return at(`/actions/${id}`);
  };
  it('the review page warns when no Google sign-in is left, or when the action doesn’t say; not when one is', async () => {
    const STOPS_ALL = 'This stops all sign-in, email too.';
    const off = { scopeId: 's1', actionNonce: 3, method: 'disable_shared_login', immediate: true };
    const remove = { scopeId: 's1', actionNonce: 3, method: 'remove_client', provider: 'google', aud: '111-a.apps.googleusercontent.com', immediate: true };
    const cases: [Record<string, unknown>, boolean][] = [
      [{ ...off, googleLeft: false }, true],
      [{ ...remove, googleLeft: false }, true],
      [off, true],
      [remove, true],
      [{ ...off, googleLeft: true }, false],
      [{ ...remove, googleLeft: true }, false],
      [{ ...remove, provider: 'email', aud: 'email:s1', googleLeft: true }, false],
      [{ ...remove, provider: 'email', aud: 'email:s1' }, false],
      [{ scopeId: 's1', actionNonce: 3, method: 'propose_change', change: { kind: 'SetAllowShared' } }, false],
    ];
    for (const [i, [decoded, warned]] of cases.entries()) {
      ownerAction(`act_ssssssssssss${i + 1}`, decoded);
      // A warning, not a block: the confirm button is there either way.
      expect(await screen.findByRole('button', { name: 'Confirm with Google' })).toHaveProperty('disabled', false);
      expect(screen.queryByText(STOPS_ALL) !== null, JSON.stringify(decoded)).toBe(warned);
      cleanup();
    }
  });
  const ACTION_JARGON = /\bscopes?\b|timelock|contract|nonce|relay|method/iu;

  it('the review page of a wallet settings change: its title, the ID as a labelled value, what it does and when, in plain words', async () => {
    ownerAction('act_444444444444', { scopeId: 's1', actionNonce: 3, method: 'propose_change', change: { kind: 'SetOwners', owners: [{ kind: 'member', userId: 'usr_a', email: 'me@partner.example', orgOwner: true }] } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Change wallet settings' })).toBeTruthy();
    expect(screen.getByText(/^Wallet settings ID:/u).textContent).toBe('Wallet settings ID: s1. Journear sends it to the NEAR blockchain, where your confirmation with Google becomes public (it carries no email address).');
    expect(screen.getByText('Replace the on-chain owners with:')).toBeTruthy();
    expect(screen.getByText('Not at once. It waits a set period, during which any on-chain owner can cancel it; then any owner clicks Execute on the wallet settings page to make it take effect.')).toBeTruthy();
    expect(document.querySelector('main')!.textContent).not.toMatch(ACTION_JARGON);
    cleanup();
    ownerAction('act_555555555555', { scopeId: 's1', actionNonce: 3, method: 'cancel_change', changeId: 4, change: { kind: 'AddClient', provider: 'google', aud: '123-abc.apps.googleusercontent.com' }, unlockAt: Date.now() + 60_000 });
    expect(await screen.findByText((_, el) => el?.tagName === 'P' && el.textContent === 'Add the Google client 123-abc.apps.googleusercontent.com to these wallet settings.')).toBeTruthy();
    expect(screen.getByText('Cancel pending change #4:')).toBeTruthy();
    expect(screen.getByText('At once, when you confirm.')).toBeTruthy();
    expect(document.querySelector('main')!.textContent).not.toMatch(ACTION_JARGON);
    cleanup();
    ownerAction('act_666666666666', { scopeId: 's1', actionNonce: 3, method: 'remove_client', provider: 'email', aud: 'email:s1', immediate: true });
    expect(await screen.findByText('Remove Journear’s email client from these wallet settings, at once: users of the apps sharing them stop being able to sign in with email.')).toBeTruthy();
    expect(screen.getByText('At once, when you confirm.')).toBeTruthy();
    cleanup();
    ownerAction('act_777777777777', { scopeId: 's1', actionNonce: 3, method: 'disable_shared_login', immediate: true });
    expect(await screen.findByText(/^Turn shared login off, at once: users can’t sign in through Journear’s shared clients to the apps sharing these wallet settings any more\./u)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Back to wallet settings/u }).getAttribute('href')).toBe('/orgs/org_a/scopes/s1');
    expect(document.querySelector('main')!.textContent).not.toMatch(ACTION_JARGON);
  });
});

describe('the Users screen (D310, D346)', () => {
  it('the tab is shown only when the server has the screen on', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: org() };
    routes['/api/orgs/org_a/apps'] = { body: { apps: [] } };
    at('/orgs/org_a');
    await screen.findByText(/No apps yet/u);
    expect(screen.queryByRole('link', { name: 'Users' })).toBeNull();
    cleanup();
    routes['/api/me'] = { body: { ...ME, features: { users: true } } };
    at('/orgs/org_a');
    expect(await screen.findByRole('link', { name: 'Users' })).toBeTruthy();
  });

  const USER = { userId: 'u1_AbCdEfGhIjKlMnOpQrStUv', supportId: 'HANA-ABCD-EFGH', scopeId: 's1', createdAt: 0, lastSeenAt: 0, accounts: [{ kind: 'google', status: 'active' }, { kind: 'email', status: 'pending' }], wallets: [{ chain: 'evm', address: '0x52908400098527886E0F7030069857D2E4169EE7', firstSeenAt: 0, lastUsedAt: 0 }], email: null, name: null as { givenName: string | null; familyName: string | null } | null };
  const usersOn = () => {
    routes['/api/me'] = { body: { ...ME, features: { users: true } } };
    routes['/api/orgs/org_a'] = { body: org('viewer') };
  };

  it('shows the User ID, the Support ID, account kinds and wallets; an unshared name and email as "Not shared"; nothing else', async () => {
    usersOn();
    routes['/api/orgs/org_a/users'] = { body: { users: [USER] } };
    at('/orgs/org_a/users');
    expect(await screen.findByText('u1_AbCdEfGhIjKlMnOpQrStUv')).toBeTruthy();
    expect(screen.getByText('HANA-ABCD-EFGH')).toBeTruthy();
    expect(screen.getByText('Google, Email (pending)')).toBeTruthy();
    expect(screen.getByText(/0x52908400098527886E0F7030069857D2E4169EE7/u)).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Email' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Name' })).toBeTruthy();
    expect(screen.getAllByText('Not shared')).toHaveLength(2); // the name and the email
    expect(document.body.textContent).not.toMatch(/@(?!partner\.example)/u);
  });

  it('a shared address in the Email column; the search hint names a full email address (exact match among shared ones)', async () => {
    usersOn();
    routes['/api/orgs/org_a/users'] = { body: { users: [{ ...USER, email: 'ada@user.example' }] } };
    routes['/api/orgs/org_a/users?search=ada%40user.example'] = { body: { users: [{ ...USER, email: 'ada@user.example' }] } };
    at('/orgs/org_a/users');
    expect(await screen.findByText('ada@user.example')).toBeTruthy();
    expect(screen.getAllByText('Not shared')).toHaveLength(1); // the name only
    const box = screen.getByLabelText(/full email address/u);
    expect(screen.getByText(/matches exactly, and only among the addresses users shared with your apps/u)).toBeTruthy();
    fireEvent.change(box, { target: { value: ' ada@user.example ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/orgs/org_a/users?search=ada%40user.example')).toBe(true));
  });

  it('the list sits in the card wrapper; a wallet is shortened on screen, read out whole and copied whole', async () => {
    usersOn();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const address = USER.wallets[0]!.address;
    routes['/api/orgs/org_a/users'] = { body: { users: [USER] } };
    routes['/api/orgs/org_a/users/u1_AbCdEfGhIjKlMnOpQrStUv'] = { body: { user: { ...USER, emails: [] } } };
    at('/orgs/org_a/users');
    const table = (await screen.findByRole('columnheader', { name: 'Wallets' })).closest('table')!;
    expect(table.parentElement!.classList.contains('jp-table-wrap')).toBe(true);
    const short = within(table).getByText('0x5290…9EE7');
    expect(short.getAttribute('aria-hidden')).toBe('true');
    const whole = within(table).getByText(address);
    expect(whole.className).toBe('visually-hidden');
    expect(whole.closest('code')!.getAttribute('title')).toBe(address);
    fireEvent.click(within(table).getByRole('button', { name: 'Copy EVM address' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(address));
    fireEvent.click(within(table).getByRole('button', { name: 'Copy User ID' }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('u1_AbCdEfGhIjKlMnOpQrStUv'));
    // The detail shows the address in full, with its own copy button.
    fireEvent.click(screen.getByRole('button', { name: 'Open u1_AbCdEfGhIjKlMnOpQrStUv' }));
    const detail = (await screen.findByRole('heading', { name: 'User' })).closest('section')!;
    await waitFor(() => expect(within(detail).getByText(address).tagName).toBe('CODE'));
    fireEvent.click(within(detail).getByRole('button', { name: 'Copy EVM address' }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(address));
    fireEvent.click(within(detail).getByRole('button', { name: 'Copy User ID' }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('u1_AbCdEfGhIjKlMnOpQrStUv'));
  });

  it('a NEAR account is listed and copied like the others; a user without one says "No NEAR account yet" in the detail (D755)', async () => {
    usersOn();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const near = 'a8f3c2d17e4b9056c1d2e3f40718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b';
    const withNear = { ...USER, wallets: [...USER.wallets, { chain: 'near', address: near, firstSeenAt: 0, lastUsedAt: 0 }] };
    const other = { ...USER, userId: 'u1_ZyXwVuTsRqPoNmLkJiHgFA', supportId: 'HANA-ZZZZ-ZZZZ' };
    routes['/api/orgs/org_a/users'] = { body: { users: [withNear, other] } };
    routes['/api/orgs/org_a/users/u1_AbCdEfGhIjKlMnOpQrStUv'] = { body: { user: { ...withNear, emails: [] } } };
    routes['/api/orgs/org_a/users/u1_ZyXwVuTsRqPoNmLkJiHgFA'] = { body: { user: { ...other, emails: [] } } };
    at('/orgs/org_a/users');
    const table = (await screen.findByRole('columnheader', { name: 'Wallets' })).closest('table')!;
    expect(within(table).getByText('a8f3c2…1a2b')).toBeTruthy();
    expect(within(table).getAllByText('NEAR')).toHaveLength(1);
    // The list says nothing for the user without one (no empty NEAR row in a table cell).
    expect(within(table).queryByText('No NEAR account yet')).toBeNull();
    fireEvent.click(within(table).getByRole('button', { name: 'Copy NEAR address' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(near));
    fireEvent.click(screen.getByRole('button', { name: 'Open u1_AbCdEfGhIjKlMnOpQrStUv' }));
    const detail = (await screen.findByRole('heading', { name: 'User' })).closest('section')!;
    await waitFor(() => expect(within(detail).getByText(near).tagName).toBe('CODE'));
    expect(within(detail).queryByText('No NEAR account yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open u1_ZyXwVuTsRqPoNmLkJiHgFA' }));
    expect(await screen.findByText('No NEAR account yet')).toBeTruthy();
    // The search hint names a NEAR account.
    expect((screen.getByRole('searchbox') as HTMLInputElement).placeholder).toMatch(/NEAR account/u);
  });

  it('a user’s detail lists each app’s shared address with its date, or "Not shared"', async () => {
    usersOn();
    const sharedAt = Date.UTC(2026, 10, 2, 12);
    routes['/api/orgs/org_a/users'] = { body: { users: [{ ...USER, email: 'ada@user.example' }, { ...USER, userId: 'u1_ZyXwVuTsRqPoNmLkJiHgFA', supportId: 'HANA-ZZZZ-ZZZZ' }] } };
    routes['/api/orgs/org_a/users/u1_AbCdEfGhIjKlMnOpQrStUv'] = {
      body: { user: { ...USER, email: 'ada@user.example', emails: [{ appId: 'app_1', appName: 'Wallet', email: 'ada@user.example', sharedAt }, { appId: 'app_2', appName: 'Shop', email: 'ada@work.example', sharedAt }] } },
    };
    routes['/api/orgs/org_a/users/u1_ZyXwVuTsRqPoNmLkJiHgFA'] = { body: { user: { ...USER, userId: 'u1_ZyXwVuTsRqPoNmLkJiHgFA', supportId: 'HANA-ZZZZ-ZZZZ', emails: [] } } };
    at('/orgs/org_a/users');
    fireEvent.click(await screen.findByRole('button', { name: 'Open u1_AbCdEfGhIjKlMnOpQrStUv' }));
    const day = new Date(sharedAt).toLocaleDateString(undefined, { dateStyle: 'medium' });
    expect(await screen.findByText(`Shared with Wallet on ${day}`)).toBeTruthy();
    expect(screen.getByText(`Shared with Shop on ${day}`)).toBeTruthy();
    expect(screen.getByText('ada@work.example')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open u1_ZyXwVuTsRqPoNmLkJiHgFA' }));
    await waitFor(() => expect(screen.queryByText(/Shared with Wallet/u)).toBeNull());
    const detail = (await screen.findByRole('heading', { name: 'User' })).closest('section')!;
    await waitFor(() => expect(within(detail).getAllByText('Not shared')).toHaveLength(2)); // the detail's name and email
  });

  it('a shared name (D714) in the Name column and the detail, as text only; a one-part name says which part it is', async () => {
    usersOn();
    const markup = '<img src=x onerror=alert(1)>';
    const ada = { ...USER, name: { givenName: 'Ada', familyName: 'Lovelace' } };
    const solo = { ...USER, userId: 'u1_ZyXwVuTsRqPoNmLkJiHgFA', supportId: 'HANA-ZZZZ-ZZZZ', name: { givenName: null, familyName: markup } };
    routes['/api/orgs/org_a/users'] = { body: { users: [ada, solo] } };
    routes['/api/orgs/org_a/users/u1_AbCdEfGhIjKlMnOpQrStUv'] = { body: { user: { ...ada, emails: [] } } };
    routes['/api/orgs/org_a/users/u1_ZyXwVuTsRqPoNmLkJiHgFA'] = { body: { user: { ...solo, emails: [] } } };
    at('/orgs/org_a/users');
    const table = (await screen.findByRole('columnheader', { name: 'Name' })).closest('table')!;
    expect(within(table).getByText('Ada Lovelace').tagName).toBe('TD');
    expect(within(table).getByText(markup).tagName).toBe('TD');
    expect(within(table).getAllByText('Not shared')).toHaveLength(2); // both emails
    expect(document.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open u1_AbCdEfGhIjKlMnOpQrStUv' }));
    const detail = (await screen.findByRole('heading', { name: 'User' })).closest('section')!;
    await waitFor(() => expect(within(detail).getByText('Ada Lovelace').tagName).toBe('DD'));
    expect(within(detail).queryByText(/name only/u)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open u1_ZyXwVuTsRqPoNmLkJiHgFA' }));
    await waitFor(() => expect(within(screen.getByRole('heading', { name: 'User' }).closest('section')!).getByText('(last name only)')).toBeTruthy());
    const dd = within(screen.getByRole('heading', { name: 'User' }).closest('section')!).getByText('(last name only)').closest('dd')!;
    expect(dd.textContent).toBe(`${markup} (last name only)`);
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('one person across the org’s apps (D925)', () => {
  /** A label of the facts, its "(all your apps)" on a line of its own. */
  const dt = (text: string) => (_: string, el: Element | null) => el?.tagName === 'DT' && el.textContent === text;
  const PERSON = { userId: 'u1_AbCdEfGhIjKlMnOpQrStUv', supportId: 'HANA-ABCD-EFGH', scopeId: 's1', createdAt: 0, lastSeenAt: 0, accounts: [{ kind: 'google', status: 'active' }], wallets: [], email: null, name: null, sharedScope: true };
  const LINK = {
    userId: PERSON.userId,
    supportId: PERSON.supportId,
    scopeId: 's1',
    match: { kind: 'supportId', of: 'app', appId: 'app_stamps' },
    apps: [
      { appId: 'app_stamps', appName: 'Stamp Rally', userId: 'u1_ZyXwVuTsRqPoNmLkJiHgFA', supportId: 'HANA-7Q2M-K4XP', firstSeenAt: Date.UTC(2026, 10, 20), lastSeenAt: Date.UTC(2026, 10, 24) },
      { appId: 'app_coffee', appName: 'Coffee Club', userId: PERSON.userId, supportId: PERSON.supportId, firstSeenAt: Date.UTC(2026, 10, 1), lastSeenAt: Date.UTC(2026, 10, 2) },
    ],
    truncated: false,
  };
  const setUp = (role: 'owner' | 'viewer') => {
    routes['/api/me'] = { body: { ...ME, features: { users: true } } };
    routes['/api/orgs/org_a'] = { body: org(role) };
    routes['/api/orgs/org_a/apps'] = { body: { apps: [{ ...APP, sharedScope: true }] } };
    routes['/api/orgs/org_a/users'] = { body: { users: [PERSON] } };
    routes[`/api/orgs/org_a/users/${PERSON.userId}`] = { body: { user: { ...PERSON, emails: [] } } };
    routes['/api/orgs/org_a/users/link'] = () => ({ body: { link: LINK } });
  };

  it('the list and the detail label a shared wallet’s IDs as the person’s for all your apps', async () => {
    setUp('viewer');
    at('/orgs/org_a/users');
    expect(await screen.findByText(PERSON.userId)).toBeTruthy();
    expect(screen.getAllByText('all your apps')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: `Open ${PERSON.userId}` }));
    expect(await screen.findByText(dt('User ID (all your apps)'))).toBeTruthy();
    expect(screen.getByText(dt('Support ID (all your apps)'))).toBeTruthy();
  });

  it('a viewer: no search across apps, and the detail says only owners can see each app’s ID; nothing is asked of the server', async () => {
    setUp('viewer');
    at('/orgs/org_a/users');
    fireEvent.click(await screen.findByRole('button', { name: `Open ${PERSON.userId}` }));
    expect(await screen.findByText('Only owners can see this person’s ID on each of your apps.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show their ID on each app' })).toBeNull();
    expect(screen.queryByText('Find a person by an app’s ID')).toBeNull();
    expect(calls.some((c) => c.url === '/api/orgs/org_a/users/link')).toBe(false);
  });

  it('an owner opens “This person on your apps”: one POST (purpose panel), each app’s IDs, the sharing rule beside them', async () => {
    setUp('owner');
    at('/orgs/org_a/users');
    fireEvent.click(await screen.findByRole('button', { name: `Open ${PERSON.userId}` }));
    // Nothing is looked up until the owner asks.
    fireEvent.click(await screen.findByRole('button', { name: 'Show their ID on each app' }));
    const section = (await screen.findByRole('heading', { name: 'This person on your apps' })).closest('section')!;
    await waitFor(() => expect(within(section).getByText('u1_ZyXwVuTsRqPoNmLkJiHgFA')).toBeTruthy());
    expect(bodyOf('/api/orgs/org_a/users/link')).toEqual({ query: PERSON.userId, purpose: 'panel' });
    expect(within(section).getByText('HANA-7Q2M-K4XP')).toBeTruthy();
    expect(within(section).getByText('Stamp Rally')).toBeTruthy();
    expect(within(section).getByText('Never give one partner another partner’s ID for the same person. Each partner should only see its own.')).toBeTruthy();
    expect(within(section).getByText('Only owners can see this. Each look-up is recorded in your Audit.')).toBeTruthy();
  });

  it('an owner finds a person by an app’s Support ID: one POST (purpose search), which code it is, and Open this person', async () => {
    setUp('owner');
    at('/orgs/org_a/users');
    const box = await screen.findByLabelText('User ID or Support ID from one of your apps');
    fireEvent.change(box, { target: { value: 'hana-7q2m-k4xp' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText('This is the Support ID Stamp Rally has for this person.')).toBeTruthy();
    expect(bodyOf('/api/orgs/org_a/users/link')).toEqual({ query: 'hana-7q2m-k4xp', purpose: 'search' });
    fireEvent.click(screen.getByRole('button', { name: 'Open this person' }));
    expect(await screen.findByText(dt('User ID (all your apps)'))).toBeTruthy();
  });

  it('a refusal reads in plain words: not found, ambiguous, the limits', async () => {
    setUp('owner');
    let answer: { status: number; body: unknown } = { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
    routes['/api/orgs/org_a/users/link'] = () => answer;
    at('/orgs/org_a/users');
    const box = await screen.findByLabelText('User ID or Support ID from one of your apps');
    fireEvent.change(box, { target: { value: 'HANA-ZZZZ-ZZZZ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText('Not found, or you aren’t a member of it.')).toBeTruthy();
    answer = { status: 409, body: { error: { code: 'ambiguous', message: 'More than one person has this Support ID: ask for their User ID' } } };
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText('More than one person has this Support ID. Ask for their User ID instead.')).toBeTruthy();
  });

  it('an org with no shared wallet: no search across apps, even for an owner', async () => {
    setUp('owner');
    routes['/api/orgs/org_a/apps'] = { body: { apps: [APP] } };
    routes['/api/orgs/org_a/users'] = { body: { users: [{ ...PERSON, sharedScope: false }] } };
    at('/orgs/org_a/users');
    expect(await screen.findByText(PERSON.userId)).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/orgs/org_a/apps')).toBe(true));
    expect(screen.queryByText('Find a person by an app’s ID')).toBeNull();
    expect(screen.queryByText('all your apps')).toBeNull();
  });
});
