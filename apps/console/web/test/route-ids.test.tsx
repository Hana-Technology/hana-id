// D952: the ids in the console's addresses. React Router decodes a param (`%2F` becomes `/`), so every id is checked
// against the server's shape (route-ids.tsx CheckIds) before a page reads it: a malformed or encoded one shows "There's
// no page here" and nothing at all is fetched. API paths are built by `apiPath`, which encodes each segment; no page
// builds one by hand.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiPath, resetSession } from '../src/api.ts';
import { App } from '../src/App.tsx';
import { PARAM_SHAPES, paramsWellFormed } from '../src/route-ids.tsx';
import { ConsoleRouter } from '../src/router.tsx';

type Answer = { status?: number; body: unknown };
let routes: Record<string, Answer>;
let calls: string[];

beforeEach(() => {
  resetSession();
  routes = {};
  calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input).replace(/^https?:\/\/[^/]+/u, '');
    calls.push(url);
    const a = routes[url] ?? { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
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

const SRC = join(__dirname, '../src');
const PKC = 'pkc_Kq2Lm9Xc4PzWb7';
const ACTION = 'act_Kq2Lm9Xc4PzWb7';
const TOKEN = `#t=${'T'.repeat(43)}`;

describe('apiPath', () => {
  it('leaves an API path of well-formed ids exactly as a hand-built one', () => {
    const org = 'org_a';
    const app = 'app_1';
    expect(apiPath`/api/orgs/${org}/apps/${app}`).toBe('/api/orgs/org_a/apps/app_1');
    expect(apiPath`/api/orgs/${org}/statements/${'2026-01'}.${'csv'}`).toBe('/api/orgs/org_a/statements/2026-01.csv');
    expect(apiPath`/api/actions/${ACTION}/google`).toBe(`/api/actions/${ACTION}/google`);
    expect(apiPath`/api/me`).toBe('/api/me');
    expect(apiPath`/api/orgs/${'org_a'}/x/${7}`).toBe('/api/orgs/org_a/x/7');
  });

  it('keeps every value in its own segment: a slash, a query, a fragment or a percent is encoded', () => {
    expect(apiPath`/api/orgs/${'org_a'}/apps/${'../../x'}`).toBe('/api/orgs/org_a/apps/..%2F..%2Fx');
    expect(apiPath`/api/orgs/${'org_a?x=1'}/apps`).toBe('/api/orgs/org_a%3Fx%3D1/apps');
    expect(apiPath`/api/orgs/${'org_a#x'}/apps`).toBe('/api/orgs/org_a%23x/apps');
    expect(apiPath`/api/orgs/${'%2e%2e'}/apps`).toBe('/api/orgs/%252e%252e/apps');
    expect(apiPath`/api/orgs/${'a\\b'}/apps`).toBe('/api/orgs/a%5Cb/apps');
    // What the browser makes of it: still the same endpoint, the value one segment of it.
    expect(new URL(apiPath`/api/orgs/${'org_a'}/apps/${'../../x'}`, 'https://console.test').pathname).toBe('/api/orgs/org_a/apps/..%2F..%2Fx');
  });

  it('refuses a value that is empty or a dot segment, and a path outside /api/', () => {
    expect(() => apiPath`/api/orgs/${''}/apps`).toThrow(/empty or dot/u);
    expect(() => apiPath`/api/orgs/${'.'}/apps`).toThrow(/empty or dot/u);
    expect(() => apiPath`/api/orgs/${'..'}/apps`).toThrow(/empty or dot/u);
    expect(() => apiPath`/orgs/${'org_a'}`).toThrow(/starts with \/api\//u);
  });

  it('builds every API path with a value in it in the SPA: no page interpolates one by hand', () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/u.test(f) ? [join(dir, f)] : []));
    const handBuilt = files(SRC).flatMap((f) => {
      const text = readFileSync(f, 'utf8');
      return [...text.matchAll(/`\/api\/[^`]*\$\{/gu)].filter((m) => text.slice(m.index - 'apiPath'.length, m.index) !== 'apiPath').map((m) => `${f}: ${m[0]}`);
    });
    expect(handBuilt).toEqual([]);
    // The scan finds what it looks for.
    expect(files(SRC).some((f) => readFileSync(f, 'utf8').includes('apiPath`/api/orgs/${org}/apps/${app}`'))).toBe(true);
  });
});

describe('the shapes', () => {
  it('every route param in App.tsx has a shape (a new one can’t slip through unchecked)', () => {
    const names = [...readFileSync(join(SRC, 'App.tsx'), 'utf8').matchAll(/path="[^"]*"/gu)].flatMap((m) => [...m[0].matchAll(/:([A-Za-z]+)/gu)].map((p) => p[1]!));
    expect(new Set(names)).toEqual(new Set(Object.keys(PARAM_SHAPES)));
  });

  it('takes the ids the server issues and nothing else', () => {
    const ok: Record<string, string[]> = {
      org: ['org_a', 'org_legacy', `org_${'A'.repeat(64)}`],
      app: ['app_1', 'app_9xK2'],
      changeId: ['gc_1', 'lc_1'],
      grantId: ['og_1'],
      keyId: [PKC],
      id: [ACTION, 'act_111111111111'],
      scope: ['global', 's1', 'sz9'],
      month: ['2026-01', '2026-12'],
      labelId: ['pl_1', 'new'],
    };
    const bad: Record<string, string[]> = {
      org: ['', 'org_', 'org_a/..', '../x', 'org_a?x', 'org_a#x', 'org-a', `org_${'A'.repeat(65)}`, 'app_1', '%2e%2e'],
      app: ['app_', 'app_1/..', '..', 'app_1?', 'org_a'],
      changeId: ['gc_', 'xc_1', 'gc_1/..', 'gc_1?'],
      grantId: ['og_', 'og_1/..'],
      keyId: ['pkc_short', `${PKC}/..`, 'pkc_0OIl00000000'],
      id: ['act_1', `${ACTION}/..`, 'act_0OIl00000000'],
      scope: ['S1', 's', 's1/..', 'globalx'],
      month: ['2026-13', '2026-1', '2026-01/..', '2026-00'],
      labelId: ['pl_', 'New', 'pl_1/..'],
    };
    for (const [name, values] of Object.entries(ok)) for (const v of values) expect(paramsWellFormed({ [name]: v }), `${name} ${v}`).toBe(true);
    for (const [name, values] of Object.entries(bad)) for (const v of values) expect(paramsWellFormed({ [name]: v }), `${name} ${v}`).toBe(false);
    // An unknown page's rest (`*`) is no id; a param nobody named is refused.
    expect(paramsWellFormed({ org: 'org_a', '*': 'any/thing' })).toBe(true);
    expect(paramsWellFormed({ other: 'x' })).toBe(false);
  });
});

describe('a malformed or encoded id in the address', () => {
  // [param, address]: each id's place in the console's routes, with a path, a query, a fragment or a wrong shape in it.
  const cases: [string, string][] = [
    ['org', '/orgs/org_a%2F..%2Forg_b'],
    ['org', '/orgs/org_a%2F..%2Forg_b/apps/app_1/suspend'],
    ['org', '/orgs/..%2F..%2Fx/members'],
    ['org', '/orgs/org_a%3Fx/apps/app_1'],
    ['org', '/orgs/org_a%23x/apps/app_1'],
    ['org', '/orgs/not-an-org/usage'],
    ['app', '/orgs/org_a/apps/..%2F..%2Forg_b%2Fapps%2Fapp_2'],
    ['app', '/orgs/org_a/apps/app_1%2F..%2F..%2F..%2F..%2Fx/origins'],
    ['app', '/orgs/org_a/apps/app_1%3Fx/keys'],
    ['changeId', '/orgs/org_a/apps/app_1/confirm/gc_1%2F..%2F..%2Fapps%2Fapp_2'],
    ['changeId', `/cancel/gc_1%2F..${TOKEN}`],
    ['changeId', `/remove/..%2Fx${TOKEN}`],
    ['changeId', '/confirm/gc_1%3Fx'],
    ['grantId', `/cancel-owner/og_1%2F..${TOKEN}`],
    ['keyId', '/orgs/org_a/platform-keys/..%2F..%2Forg_b%2Fplatform-keys'],
    ['keyId', '/confirm-platform-key/pkc_x%2F..'],
    ['keyId', `/cancel-platform-key/not-a-key${TOKEN}`],
    ['keyId', `/revoke-platform-key/${PKC}%2F..${TOKEN}`],
    ['id', '/actions/..%2Forgs%2Forg_a'],
    ['id', '/actions/act_1'],
    ['scope', '/orgs/org_a/scopes/s1%2F..%2F..%2Fapps'],
    ['month', '/orgs/org_a/statements/2026-01%2F..'],
    ['labelId', '/orgs/org_a/apps/app_1/labels/pl_1%2F..'],
    ['labelId', '/orgs/org_a/apps/app_1/labels/newer'],
  ];

  it.each(cases)('%s: %s has no page, and nothing is fetched', async (_param, address) => {
    at(address);
    expect(await screen.findByRole('heading', { name: 'There’s no page here' })).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('the way back goes to the org’s apps when the org is well formed, else to the console’s start', async () => {
    at('/orgs/org_a/apps/..%2F..%2Forg_b%2Fapps%2Fapp_2');
    expect((await screen.findByRole('link', { name: 'Go to your apps' })).getAttribute('href')).toBe('/orgs/org_a');
    cleanup();
    at('/orgs/org_a%2F..%2Forg_b/apps/app_1');
    expect((await screen.findByRole('link', { name: 'Go to the console' })).getAttribute('href')).toBe('/');
  });
});

describe('a well-formed id', () => {
  const ME = { user: { id: 'usr_a', email: 'me@partner.example' }, memberships: [{ orgId: 'org_a', orgName: 'Acme', status: 'active', role: 'owner' }] };

  it('opens its page and fetches exactly its own paths, as before', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    routes['/api/orgs/org_a/apps'] = { body: { apps: [] } };
    at('/orgs/org_a');
    expect(await screen.findByRole('heading', { name: 'Apps' })).toBeTruthy();
    expect(new Set(calls)).toEqual(new Set(['/api/me', '/api/orgs/org_a', '/api/orgs/org_a/apps']));
  });

  it('an id written with an escape that decodes to a well-formed id is that id', async () => {
    routes['/api/me'] = { body: ME };
    routes['/api/orgs/org_a'] = { body: { org: { id: 'org_a', name: 'Acme', status: 'active' }, role: 'owner' } };
    routes['/api/orgs/org_a/apps'] = { body: { apps: [] } };
    at('/orgs/org%5Fa');
    expect(await screen.findByRole('heading', { name: 'Apps' })).toBeTruthy();
    expect(calls).toContain('/api/orgs/org_a/apps');
  });

  it('an action’s page reads its own action only', async () => {
    routes['/api/me'] = { body: ME };
    routes[`/api/actions/${ACTION}`] = { body: { id: ACTION, kind: 'org.policy', status: 'ok', decoded: { requiredHd: null }, expiresAt: Date.now() + 60_000, returnTo: '/orgs/org_a/members', outcome: { status: 'ok' } } };
    at(`/actions/${ACTION}`);
    expect(await screen.findByText(/^Done\./u)).toBeTruthy();
    expect(new Set(calls)).toEqual(new Set(['/api/me', `/api/actions/${ACTION}`]));
  });
});
