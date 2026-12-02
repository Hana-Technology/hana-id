// D952: the SPA's error boundary. A page that throws while it draws shows one plain card ("Something went wrong",
// reload) instead of a blank page, and never the error's own text.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSession } from '../src/api.ts';
import { App } from '../src/App.tsx';
import { ErrorBoundary, reload } from '../src/boundary.tsx';
import { ConsoleRouter } from '../src/router.tsx';

let routes: Record<string, unknown>;

beforeEach(() => {
  resetSession();
  routes = {};
  // React reports a caught render error on the console; keep the test output clean.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input).replace(/^https?:\/\/[^/]+/u, '');
    const body = routes[url];
    return new Response(JSON.stringify(body ?? { error: { code: 'not_found', message: 'Not found' } }), { status: body ? 200 : 404, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SECRET = 'secret-detail-from-an-answer-1234';

function Thrower(): never {
  throw new Error(SECRET);
}

describe('the error boundary', () => {
  it('a throw while drawing: the plain card, never the error’s text; Reload the page reloads', () => {
    const page = vi.spyOn(reload, 'page').mockImplementation(() => {});
    render(
      <ErrorBoundary>
        <Thrower />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    expect(screen.getByText('Reload the page. If it happens again, contact Journear.')).toBeTruthy();
    expect(document.body.textContent).not.toContain(SECRET);
    fireEvent.click(screen.getByRole('button', { name: 'Reload the page' }));
    expect(page).toHaveBeenCalledOnce();
  });

  it('around the whole SPA: an answer of the wrong shape breaks a page, and the card shows instead of a blank page', async () => {
    routes['/api/me'] = { user: { id: 'usr_a', email: 'me@partner.example' }, memberships: [{ orgId: 'org_a', orgName: 'Acme', status: 'active', role: 'owner' }] };
    // The org's answer without its `org`: the frame reads `org.status` and throws.
    routes['/api/orgs/org_a'] = { role: 'owner' };
    window.history.replaceState(null, '', '/orgs/org_a');
    render(
      <ConsoleRouter>
        <App />
      </ConsoleRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/undefined|reading|TypeError/u);
  });

  it('nothing changes when nothing throws', () => {
    render(
      <ErrorBoundary>
        <p>Fine</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('Fine')).toBeTruthy();
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });
});
