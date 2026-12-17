// The network-change spec's dropped stylesheet (src/server/drop-stylesheet.ts): only a context that sends the cookie is
// touched; its rule path's stylesheet requests have their connection dropped (the first of each load after a hold),
// on that path's first `loads` loads only; and `serve` destroys the socket for a DropConnection, answering nothing.
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { DROP_AFTER_MS, DROP_STYLESHEET_COOKIE, dropStylesheets } from '../src/server/drop-stylesheet.ts';
import { DropConnection, serve } from '../src/server/http.ts';

const ORIGIN = 'http://127.0.0.1:1';
const CSS = '/assets/auth-AAAAAAAA.css';

function req(path: string, cookie: string | null, accept = '*/*'): Request {
  const headers = new Headers({ accept });
  if (cookie !== null) headers.set('cookie', cookie);
  return new Request(`${ORIGIN}${path}`, { headers });
}
const doc = (path: string, cookie: string | null) => req(path, cookie, 'text/html,application/xhtml+xml');
const cookie = (rule: string) => `other=1; ${DROP_STYLESHEET_COOKIE}=${encodeURIComponent(rule)}`;

/** What the wrapped handler did with a request: served it, or dropped its connection (at once or after the hold). */
async function outcome(h: ReturnType<typeof dropStylesheets>, r: Request): Promise<'served' | 'dropped' | 'held, dropped'> {
  const at = Date.now();
  try {
    await h(r, new AbortController().signal);
    return 'served';
  } catch (e) {
    expect(e).toBeInstanceOf(DropConnection);
    return Date.now() - at >= DROP_AFTER_MS - 5 ? 'held, dropped' : 'dropped';
  }
}

describe('dropStylesheets', () => {
  it('no cookie, or one that is not a rule: every request served', async () => {
    const h = dropStylesheets(() => new Response('ok'));
    for (const c of [null, 'other=1', `${DROP_STYLESHEET_COOKIE}=x`, `${DROP_STYLESHEET_COOKIE}=${encodeURIComponent('id~login~1')}`, `${DROP_STYLESHEET_COOKIE}=${encodeURIComponent('id~/login~0')}`]) {
      expect(await outcome(h, doc('/login', c))).toBe('served');
      expect(await outcome(h, req(CSS, c))).toBe('served');
    }
  });

  it('the rule path’s first loads: its first stylesheet request held then dropped, its retries dropped at once; later loads served', async () => {
    const h = dropStylesheets(() => new Response('ok'));
    const c = cookie('a~/login~2');
    expect(await outcome(h, doc('/login', c))).toBe('served');
    expect(await outcome(h, req(CSS, c))).toBe('held, dropped');
    expect(await outcome(h, req(CSS, c))).toBe('dropped');
    // Not stylesheets: served.
    expect(await outcome(h, req('/assets/login-AAAAAAAA.js', c))).toBe('served');
    // The second load: the same.
    expect(await outcome(h, doc('/login', c))).toBe('served');
    expect(await outcome(h, req(CSS, c))).toBe('held, dropped');
    // The third: served.
    expect(await outcome(h, doc('/login', c))).toBe('served');
    expect(await outcome(h, req(CSS, c))).toBe('served');
  });

  it('only while the latest document is the rule path; another context’s rule is its own', async () => {
    const h = dropStylesheets(() => new Response('ok'));
    const c = cookie('b~/login~5');
    // Before any /login document, or after another page: served.
    expect(await outcome(h, req(CSS, c))).toBe('served');
    expect(await outcome(h, doc('/login', c))).toBe('served');
    expect(await outcome(h, doc('/login/callback', c))).toBe('served');
    expect(await outcome(h, req(CSS, c))).toBe('served');
    // A non-document request (a favicon) doesn't count as a page.
    expect(await outcome(h, doc('/login', c))).toBe('served');
    expect(await outcome(h, req('/favicon.ico', c, 'image/*'))).toBe('served');
    expect(await outcome(h, req(CSS, c))).toBe('held, dropped');
    // Another context, with its own rule, hasn't loaded /login yet.
    expect(await outcome(h, req(CSS, cookie('c~/login~5')))).toBe('served');
  });

  it('serve destroys the connection of a DropConnection: no status, no bytes', async () => {
    const [server] = await serve(0, ['127.0.0.1'], () => {
      throw new DropConnection();
    });
    try {
      const { port } = server!.address() as AddressInfo;
      const err = await new Promise<NodeJS.ErrnoException>((resolve, reject) => {
        const r = httpRequest({ host: '127.0.0.1', port, path: '/x' }, (res) => reject(new Error(`answered ${res.statusCode}`)));
        r.on('error', resolve);
        r.end();
      });
      expect(err.code).toBe('ECONNRESET');
    } finally {
      server!.close();
    }
  });
});
