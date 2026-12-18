// The server's guards (D1086): 127.0.0.1 only, its own Host only, no cross-site request, GET and HEAD only, the
// start token swapped for an HttpOnly SameSite=Strict cookie, strict headers, a fixed list of files.
import { request } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACTION_PATHS, BODY_MAX, type ConsoleActions, type ConsoleData, SECURITY_HEADERS, TOKEN_HEADER, cookieName, cookieValue, guard, startConsoleServer, staticFiles, tokenMatches } from '../src/server.ts';
import { type NextActions, deployController } from '../src/deploy.ts';
import { publicNext } from '../src/resume.ts';
import { tempDir } from './temp.ts';

const TOKEN = 'k'.repeat(20) + 'Q7xZ_2-abcDEFghiJKLmn';
/** A made-up database password, built here so no fake is written in this file (.gitleaks.toml). */
const DB_PW = ['npg', 'Secret12345'].join('_');

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** A raw request, so Host and the other headers are exactly as given. */
function raw(port: number, path: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: o.method ?? 'GET', headers: { host: `127.0.0.1:${port}`, ...o.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(o.body);
  });
}

describe('guard', () => {
  const ok = { method: 'GET', host: '127.0.0.1:4870', origin: undefined, secFetchSite: undefined, cookie: undefined };
  it('lets a same-origin GET or HEAD through, on 127.0.0.1 or localhost', () => {
    expect(guard(ok, 4870)).toEqual({ ok: true });
    expect(guard({ ...ok, method: 'HEAD', host: 'localhost:4870', origin: 'http://localhost:4870', secFetchSite: 'same-origin' }, 4870)).toEqual({ ok: true });
    expect(guard({ ...ok, secFetchSite: 'none' }, 4870)).toEqual({ ok: true });
  });
  it.each([
    ['POST', { method: 'POST' }, 405],
    ['PUT', { method: 'PUT' }, 405],
    ['DELETE', { method: 'DELETE' }, 405],
    ['OPTIONS', { method: 'OPTIONS' }, 405],
    ['another name pointed at 127.0.0.1 (DNS rebinding)', { host: 'evil.example:4870' }, 421],
    ['another port', { host: '127.0.0.1:4871' }, 421],
    ['no Host', { host: undefined }, 421],
    ['0.0.0.0', { host: '0.0.0.0:4870' }, 421],
    ['a cross-origin Origin', { origin: 'https://evil.example' }, 403],
    ['an Origin on another port', { origin: 'http://127.0.0.1:9999' }, 403],
    ['a null Origin', { origin: 'null' }, 403],
    ['Sec-Fetch-Site cross-site', { secFetchSite: 'cross-site' }, 403],
    ['Sec-Fetch-Site same-site', { secFetchSite: 'same-site' }, 403],
  ])('refuses %s', (_w, change, status) => {
    const r = guard({ ...ok, ...change }, 4870);
    expect(r.ok).toBe(false);
    expect((r as { status: number }).status).toBe(status);
  });
  it('reads cookies and compares tokens exactly', () => {
    expect(cookieValue('a=1; hana_deploy_console_4870=xyz; b=2', 'hana_deploy_console_4870')).toBe('xyz');
    expect(cookieValue('hana_deploy_console_48700=xyz', 'hana_deploy_console_4870')).toBeNull();
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(`${TOKEN}x`, TOKEN)).toBe(false);
    expect(tokenMatches('', TOKEN)).toBe(false);
    expect(tokenMatches(null, TOKEN)).toBe(false);
  });
});

describe('the server', () => {
  let server: Server;
  let port: number;
  const calls: string[] = [];
  const data: ConsoleData = {
    envs: () => ['sandbox-dev'],
    landed: async (env) => (calls.push(`landed ${env}`), { env, state: 'same' }),
    wrangler: async (env) => (calls.push(`wrangler ${env}`), { env }),
    contract: async () => {
      throw new Error(`rpc failed for postgresql://u:${DB_PW}@db.example/x`);
    },
    runs: async (env) => ({ env, latest: null, history: [] }),
    log: async (_env, run, log) => {
      if (run !== '20261216T140212Z-deploy-all-3f2a1b' || log !== '05-api.log') throw new Error('no');
      return ['line 1'];
    },
    release: async () => (calls.push('release'), { held: { prs: [], more: 0 } }),
  };
  let cookie: string;

  let exchange: Reply;
  beforeAll(async () => {
    const s = await startConsoleServer({ token: TOKEN, port: 0, data });
    server = s.server;
    port = s.port;
    // Before the start link is used, nothing opens: not even a cookie holding the token.
    expect((await raw(port, '/api/envs', { headers: { cookie: `${cookieName(port)}=${TOKEN}` } })).status).toBe(401);
    exchange = await raw(port, `/?t=${TOKEN}&env=sandbox-dev`);
    const set = (exchange.headers['set-cookie'] as string[] | undefined)?.[0] ?? '';
    cookie = set.split(';')[0]!;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('listens on 127.0.0.1 only', () => {
    expect((server.address() as AddressInfo).address).toBe('127.0.0.1');
  });

  it('refuses a token shorter than 32 characters', () => {
    expect(() => startConsoleServer({ token: 'short', port: 0, data })).toThrow(/too short/u);
  });

  it('the start link: the right token gets a session cookie (HttpOnly, SameSite=Strict, named for the port) and a link without it', () => {
    expect(exchange.status).toBe(303);
    expect(exchange.headers.location).toBe('/?env=sandbox-dev');
    expect(exchange.headers['set-cookie']).toEqual([expect.stringMatching(new RegExp(`^${cookieName(port)}=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=/$`, 'u'))]);
    // The cookie holds a new random value, not the token from the link.
    expect(cookie).not.toContain(TOKEN);
  });

  it('the start link works once (PR 441\'s review, L7): used again it is refused, and the token is no cookie', async () => {
    const again = await raw(port, `/?t=${TOKEN}&env=sandbox-dev`);
    expect(again.status).toBe(401);
    expect(again.body).toContain('This link was used already');
    expect(again.headers['set-cookie']).toBeUndefined();
    expect((await raw(port, '/api/envs', { headers: { cookie: `${cookieName(port)}=${TOKEN}` } })).status).toBe(401);
    expect((await raw(port, '/api/envs', { headers: { cookie } })).status).toBe(200);
  });

  it('an env it does not know is not put in the redirect', async () => {
    const s2 = await startConsoleServer({ token: TOKEN, port: 0, data });
    try {
      expect((await raw(s2.port, `/?t=${TOKEN}&env=../../x`)).headers.location).toBe('/');
    } finally {
      await new Promise<void>((r) => s2.server.close(() => r()));
    }
  });

  it('a wrong or missing token: 401, no cookie, nothing read', async () => {
    for (const path of [`/?t=${TOKEN.slice(0, -1)}x`, '/', '/app.js', '/api/envs', '/api/landed?env=sandbox-dev']) {
      const r = await raw(port, path);
      expect(r.status, path).toBe(401);
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    const wrong = await raw(port, '/api/landed?env=sandbox-dev', { headers: { cookie: `${cookie}x` } });
    expect(wrong.status).toBe(401);
    // A cookie for another port's console is not this one's.
    expect((await raw(port, '/api/envs', { headers: { cookie: `${cookieName(port + 1)}=${cookie.split('=')[1]}` } })).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('with the cookie: the page, its files and the reads', async () => {
    const page = await raw(port, '/', { headers: { cookie } });
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.body).toContain('<script type="module" src="/app.js"></script>');
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(page.headers[k]).toBe(v);
    expect(page.headers['content-security-policy']).toContain("script-src 'self'");
    expect(page.headers['content-security-policy']).not.toMatch(/unsafe-inline|unsafe-eval|\*/u);
    for (const f of ['/app.js', '/render.js', '/app.css', '/brand/tokens.css', '/brand/components.css', '/brand/fonts.css', '/brand/fonts/ibm-plex-sans-400.woff2']) expect((await raw(port, f, { headers: { cookie } })).status, f).toBe(200);
    expect(JSON.parse((await raw(port, '/api/landed?env=sandbox-dev', { headers: { cookie } })).body)).toEqual({ env: 'sandbox-dev', state: 'same' });
    expect(JSON.parse((await raw(port, '/api/envs', { headers: { cookie } })).body)).toEqual({ envs: ['sandbox-dev'] });
  });

  it('no other file: paths outside the list are 404, whatever they try', async () => {
    for (const p of ['/../package.json', '/brand/../../.env', '/brand/fonts/../../../.secrets/sandbox-dev/neon.json', '/%2e%2e/%2e%2e/.env', '/brand/fonts/OFL-Archivo.txt', '/src/server.ts', '/index.html']) {
      const r = await raw(port, p, { headers: { cookie } });
      expect(r.status, p).toBe(404);
    }
  });

  it('an env it does not know is 400; a failing read is 500 with its message redacted', async () => {
    expect((await raw(port, '/api/landed?env=mainnet', { headers: { cookie } })).status).toBe(400);
    expect((await raw(port, '/api/landed?env=../x', { headers: { cookie } })).status).toBe(400);
    const r = await raw(port, '/api/contract?env=sandbox-dev', { headers: { cookie } });
    expect(r.status).toBe(500);
    expect(r.body).not.toContain(DB_PW);
    expect(JSON.parse(r.body).error).toContain('postgresql://[redacted]');
  });

  it('the log route: only what the data layer accepts', async () => {
    expect(JSON.parse((await raw(port, '/api/log?env=sandbox-dev&run=20261216T140212Z-deploy-all-3f2a1b&log=05-api.log', { headers: { cookie } })).body)).toEqual({ lines: ['line 1'] });
    expect((await raw(port, '/api/log?env=sandbox-dev&run=x&log=../../.env', { headers: { cookie } })).status).toBe(404);
  });

  it('refuses writes, other hosts and cross-site requests even with the cookie', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const r = await raw(port, '/api/landed?env=sandbox-dev', { method, headers: { cookie } });
      expect(r.status, method).toBe(405);
      expect(r.headers.allow).toBe('GET, HEAD');
    }
    expect((await raw(port, '/api/landed?env=sandbox-dev', { headers: { cookie, host: `rebind.evil.example:${port}` } })).status).toBe(421);
    expect((await raw(port, '/api/landed?env=sandbox-dev', { headers: { cookie, origin: 'https://evil.example' } })).status).toBe(403);
    expect((await raw(port, '/api/landed?env=sandbox-dev', { headers: { cookie, 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    // The token link from another site is refused before the token is looked at.
    expect((await raw(port, `/?t=${TOKEN}`, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect(calls.filter((c) => c.startsWith('wrangler'))).toEqual([]);
  });

  it('HEAD answers without a body', async () => {
    const r = await raw(port, '/api/envs', { method: 'HEAD', headers: { cookie } });
    expect(r.status).toBe(200);
    expect(r.body).toBe('');
  });

  it('a HEAD never runs the wrangler reads (PR 441\'s review, L4)', async () => {
    const before = calls.filter((c) => c.startsWith('wrangler')).length;
    const r = await raw(port, '/api/wrangler?env=sandbox-dev', { method: 'HEAD', headers: { cookie } });
    expect(r.status).toBe(405);
    expect(r.headers.allow).toBe('GET');
    expect(calls.filter((c) => c.startsWith('wrangler')).length).toBe(before);
    expect((await raw(port, '/api/wrangler?env=sandbox-dev', { headers: { cookie } })).status).toBe(200);
    expect(calls.filter((c) => c.startsWith('wrangler')).length).toBe(before + 1);
  });

  it('the Release panel: a GET reads it (no env needed); a HEAD never runs gh; a POST is refused', async () => {
    const before = calls.filter((c) => c === 'release').length;
    const h = await raw(port, '/api/release', { method: 'HEAD', headers: { cookie } });
    expect(h.status).toBe(405);
    expect(calls.filter((c) => c === 'release').length).toBe(before);
    const g = await raw(port, '/api/release', { headers: { cookie } });
    expect(g.status).toBe(200);
    expect(JSON.parse(g.body)).toEqual({ held: { prs: [], more: 0 } });
    expect(calls.filter((c) => c === 'release').length).toBe(before + 1);
    const p = await raw(port, '/api/release', { method: 'POST', headers: { cookie, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: '{}' });
    expect(p.status).toBe(405);
    expect(calls.filter((c) => c === 'release').length).toBe(before + 1);
  });
});

describe('staticFiles', () => {
  it('is a fixed list: the page, its script, render module and styles, the brand styles and woff2 fonts only', () => {
    const paths = [...staticFiles().keys()];
    expect(paths.filter((p) => !p.startsWith('/brand/fonts/'))).toEqual(['/', '/app.js', '/render.js', '/app.css', '/brand/tokens.css', '/brand/components.css', '/brand/fonts.css']);
    for (const p of paths.filter((x) => x.startsWith('/brand/fonts/'))) expect(p).toMatch(/^\/brand\/fonts\/[a-z0-9-]+\.woff2$/u);
  });
});

describe('the deploy actions: CSRF-proof POSTs only', () => {
  const ok = { method: 'POST', path: '/api/deploy/start', host: '127.0.0.1:4870', origin: 'http://127.0.0.1:4870', secFetchSite: 'same-origin', cookie: undefined };
  it('guard: a POST only to an action path, naming this origin, never from a link', () => {
    expect(guard(ok, 4870)).toEqual({ ok: true });
    expect(guard({ ...ok, secFetchSite: undefined, host: 'localhost:4870', origin: 'http://localhost:4870' }, 4870)).toEqual({ ok: true });
    // The Origin must be the Host it was sent to: both are this console's, but not the same address.
    expect(guard({ ...ok, origin: 'http://localhost:4870' }, 4870)).toMatchObject({ ok: false, status: 403 });
    expect(guard({ ...ok, host: 'localhost:4870' }, 4870)).toMatchObject({ ok: false, status: 403 });
    for (const [what, change, status] of [
      ['another path', { path: '/api/landed' }, 405],
      ['no path', { path: undefined }, 405],
      ['no Origin (a forged request that hides it)', { origin: undefined }, 403],
      ['a cross-origin Origin', { origin: 'https://evil.example' }, 403],
      ['a null Origin (a sandboxed frame, a data: page)', { origin: 'null' }, 403],
      ['Sec-Fetch-Site cross-site', { secFetchSite: 'cross-site' }, 403],
      ['Sec-Fetch-Site same-site (another port of 127.0.0.1)', { secFetchSite: 'same-site' }, 403],
      ['Sec-Fetch-Site none (typed or a link)', { secFetchSite: 'none' }, 403],
      ['DNS rebinding', { host: 'evil.example:4870' }, 421],
    ] as const) {
      const r = guard({ ...ok, ...change }, 4870);
      expect(r, what).toMatchObject({ ok: false, status });
    }
    expect(ACTION_PATHS).toEqual(['/api/deploy/start', '/api/deploy/answer', '/api/deploy/stop', '/api/release/coop', '/api/release/sdk-tag', '/api/release/tarballs', '/api/contract/build', '/api/contract/check', '/api/contract/propose', '/api/contract/approve', '/api/contract/execute']);
    // The release steps pass the same guard as the deploy's start, and nothing else under /api/release does.
    for (const path of ['/api/release/coop', '/api/release/sdk-tag', '/api/release/tarballs']) {
      expect(guard({ ...ok, path }, 4870), path).toEqual({ ok: true });
      for (const change of [{ origin: undefined }, { origin: 'https://evil.example' }, { origin: 'null' }, { secFetchSite: 'cross-site' }, { secFetchSite: 'same-site' }, { secFetchSite: 'none' }, { origin: 'http://localhost:4870' }]) expect(guard({ ...ok, path, ...change }, 4870), `${path} ${JSON.stringify(change)}`).toMatchObject({ ok: false, status: 403 });
      expect(guard({ ...ok, path, host: 'evil.example:4870' }, 4870)).toMatchObject({ ok: false, status: 421 });
    }
    for (const p of ['/api/release', '/api/release/coop/', '/api/release/tag', '/api/release/coop?x=1', '/api/release/sdk-tag/', '/api/release/sdk-tag?force=1', '/api/release/retag', '/api/release/publish', '/api/release/tarball']) expect(guard({ ...ok, path: p }, 4870), p).toMatchObject({ ok: false, status: 405 });
    // Build and Check, and Propose, Approve and Execute, pass the same guard as the deploy's start, and nothing else does.
    for (const path of ['/api/contract/build', '/api/contract/check', '/api/contract/propose', '/api/contract/approve', '/api/contract/execute']) {
      expect(guard({ ...ok, path }, 4870), path).toEqual({ ok: true });
      for (const change of [{ origin: undefined }, { origin: 'https://evil.example' }, { origin: 'null' }, { secFetchSite: 'cross-site' }, { secFetchSite: 'same-site' }, { secFetchSite: 'none' }, { origin: 'http://localhost:4870' }]) expect(guard({ ...ok, path, ...change }, 4870), `${path} ${JSON.stringify(change)}`).toMatchObject({ ok: false, status: 403 });
      expect(guard({ ...ok, path, host: 'evil.example:4870' }, 4870)).toMatchObject({ ok: false, status: 421 });
    }
    for (const path of ['/api/contract/sign', '/api/contract/vote', '/api/contract', '/api/contract/build/', '/api/contract/propose/', '/api/contract/Execute']) expect(guard({ ...ok, path }, 4870), path).toMatchObject({ ok: false, status: 405 });
  });

  let server: Server;
  let port: number;
  let cookie: string;
  const calls: { act: string; body: unknown; token: string | undefined }[] = [];
  const actions: ConsoleActions = {
    state: (env) => ({ env, token: 'action-token', run: null }),
    start: (body, token) => (calls.push({ act: 'start', body, token }), token === 'action-token' ? { ok: true, id: 'r1' } : { ok: false, status: 403, why: 'reload the page and try again' }),
    answer: (body, token) => (calls.push({ act: 'answer', body, token }), { ok: false, status: 409, why: 'the plan changed since you read it: read the new one' }),
    stop: (body, token) => (calls.push({ act: 'stop', body, token }), { ok: true }),
    // As the controller's: the action token, a new one after each start (a used one is stale).
    coop: (body, token) => (calls.push({ act: 'coop', body, token }), token === 'action-token' ? { ok: true, id: 'k1' } : { ok: false, status: 403, why: 'reload the page and try again' }),
    sdkTag: (body, token) => (calls.push({ act: 'sdkTag', body, token }), token === 'action-token' ? { ok: true, id: 's1' } : { ok: false, status: 403, why: 'reload the page and try again' }),
    tarballs: (body, token) => (calls.push({ act: 'tarballs', body, token }), token === 'action-token' ? { ok: true, id: 't1' } : { ok: false, status: 403, why: 'reload the page and try again' }),
    build: (body, token) => (calls.push({ act: 'build', body, token }), token === 'action-token' ? { ok: true, id: 'b1' } : { ok: false, status: 403, why: 'reload the page and try again' }),
    check: (body, token) => (calls.push({ act: 'check', body, token }), token === 'action-token' ? { ok: true, id: 'c1' } : { ok: false, status: 403, why: 'reload the page and try again' }),
    propose: (body, token) => (calls.push({ act: 'propose', body, token }), token === 'action-token' ? { ok: true, id: 'p1' } : { ok: false, status: 403, why: 'reload the page and try again' }),
    approve: (body, token) => (calls.push({ act: 'approve', body, token }), token === 'action-token' ? { ok: true, id: 'a1' } : { ok: false, status: 403, why: 'reload the page and try again' }),
    execute: (body, token) => (calls.push({ act: 'execute', body, token }), token === 'action-token' ? { ok: true, id: 'e1' } : { ok: false, status: 403, why: 'reload the page and try again' }),
  };
  const data: ConsoleData = { envs: () => ['sandbox-dev'], landed: async () => ({}), wrangler: async () => ({}), contract: async () => ({}), runs: async () => ({}), log: async () => [] };
  beforeAll(async () => {
    const s = await startConsoleServer({ token: TOKEN, port: 0, data, actions });
    server = s.server;
    port = s.port;
    cookie = ((await raw(port, `/?t=${TOKEN}`)).headers['set-cookie'] as string[])[0]!.split(';')[0]!;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  const own = () => ({ cookie, origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', [TOKEN_HEADER]: 'action-token' });
  const post = (path: string, headers: Record<string, string>, body = JSON.stringify({ env: 'sandbox-dev', kind: 'deploy' })) => raw(port, path, { method: 'POST', headers, body });

  it('the page\'s own request goes through, with its JSON body and token', async () => {
    const r = await post('/api/deploy/start', own());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true, id: 'r1' });
    expect(calls.at(-1)).toEqual({ act: 'start', body: { env: 'sandbox-dev', kind: 'deploy' }, token: 'action-token' });
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers[k]).toBe(v);
    expect(JSON.parse((await raw(port, '/api/deploy?env=sandbox-dev', { headers: { cookie } })).body)).toEqual({ env: 'sandbox-dev', token: 'action-token', run: null });
  });

  it('a forged cross-origin POST is refused before any action runs, even with the cookie (SameSite=Strict would not send it anyway)', async () => {
    const before = calls.length;
    const forged: [string, Record<string, string>, number][] = [
      ['another site', { ...own(), origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, 403],
      ['another site, no Sec-Fetch-Site', { ...own(), origin: 'https://evil.example', 'sec-fetch-site': '' }, 403],
      ['another port of 127.0.0.1', { ...own(), origin: 'http://127.0.0.1:1', 'sec-fetch-site': 'same-site' }, 403],
      ['no Origin', (({ origin: _o, ...h }) => h)(own()), 403],
      ['a form post (text/plain)', { ...own(), 'content-type': 'text/plain' }, 415],
      ['a form post (urlencoded)', { ...own(), 'content-type': 'application/x-www-form-urlencoded' }, 415],
      ['no cookie', (({ cookie: _c, ...h }) => h)(own()), 401],
      ['DNS rebinding', { ...own(), host: `rebind.evil.example:${port}` }, 421],
    ];
    for (const [what, headers, status] of forged) {
      const h = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== ''));
      expect((await post('/api/deploy/start', h)).status, what).toBe(status);
    }
    expect(calls.length).toBe(before);
    // Without the token (another page of this origin's that can't read it) the action itself refuses.
    expect((await post('/api/deploy/start', { ...own(), [TOKEN_HEADER]: 'guess' })).status).toBe(403);
  });

  it('a body over 4 KiB, or not JSON, never reaches an action; GET or HEAD on an action is 405', async () => {
    const before = calls.length;
    const big = await post('/api/deploy/answer', own(), JSON.stringify({ answer: 'x'.repeat(BODY_MAX) }));
    expect(big.status).toBe(413);
    expect((await post('/api/deploy/answer', own(), '{not json')).status).toBe(400);
    expect(calls.length).toBe(before);
    for (const method of ['GET', 'HEAD']) {
      const r = await raw(port, '/api/deploy/start', { method, headers: { cookie } });
      expect(r.status, method).toBe(405);
      expect(r.headers.allow).toBe('POST');
    }
    for (const method of ['PUT', 'PATCH', 'DELETE']) expect((await raw(port, '/api/deploy/start', { method, headers: own() })).status, method).toBe(405);
    expect(calls.length).toBe(before);
  });

  it('the COOP check: its path reaches its own action only, with the body and token as sent', async () => {
    const r = await post('/api/release/coop', own(), JSON.stringify({ env: 'sandbox-dev' }));
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true, id: 'k1' });
    expect(calls.at(-1)).toEqual({ act: 'coop', body: { env: 'sandbox-dev' }, token: 'action-token' });
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers[k]).toBe(v);
  });

  for (const [path, act] of [['/api/release/coop', 'coop'], ['/api/release/sdk-tag', 'sdkTag'], ['/api/release/tarballs', 'tarballs']] as const) it(`${path} is guarded exactly like the deploy start: a wrong Origin, no token or a stale token is refused`, async () => {
    const body = JSON.stringify({ env: 'sandbox-dev' });
    const before = calls.length;
    const refused: [string, Record<string, string>, number][] = [
      ['another site', { ...own(), origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, 403],
      ['another site, no Sec-Fetch-Site', { ...own(), origin: 'https://evil.example', 'sec-fetch-site': '' }, 403],
      ['another port of 127.0.0.1', { ...own(), origin: 'http://127.0.0.1:1', 'sec-fetch-site': 'same-site' }, 403],
      ['localhost for 127.0.0.1', { ...own(), origin: `http://localhost:${port}` }, 403],
      ['no Origin', (({ origin: _o, ...h }) => h)(own()), 403],
      ['a link or the address bar', { ...own(), 'sec-fetch-site': 'none' }, 403],
      ['a form post (text/plain)', { ...own(), 'content-type': 'text/plain' }, 415],
      ['no cookie', (({ cookie: _c, ...h }) => h)(own()), 401],
      ["another session's cookie", { ...own(), cookie: `${cookieName(port)}=${'x'.repeat(43)}` }, 401],
      ['DNS rebinding', { ...own(), host: `rebind.evil.example:${port}` }, 421],
    ];
    for (const [what, headers, status] of refused) {
      const h = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== ''));
      expect((await post(path, h, body)).status, what).toBe(status);
    }
    // A body over 4 KiB or not JSON never reaches the action.
    expect((await post(path, own(), JSON.stringify({ env: 'x'.repeat(BODY_MAX) }))).status).toBe(413);
    expect((await post(path, own(), '{not json')).status).toBe(400);
    expect(calls.length).toBe(before);
    // No token, or a stale one: the action refuses.
    const noToken = (({ [TOKEN_HEADER]: _t, ...h }) => h)(own());
    expect((await post(path, noToken, body)).status).toBe(403);
    expect(calls.at(-1)).toMatchObject({ act, token: undefined });
    expect((await post(path, { ...own(), [TOKEN_HEADER]: 'action-token-stale' }, body)).status).toBe(403);
    for (const method of ['GET', 'HEAD']) expect((await raw(port, path, { method, headers: { cookie } })).status, method).toBe(405);
    for (const method of ['PUT', 'DELETE']) expect((await raw(port, path, { method, headers: own() })).status, method).toBe(405);
  });

  it('the SDK tag and the tarballs: each path reaches its own action only, with the body and token as sent', async () => {
    for (const [path, act, id] of [['/api/release/sdk-tag', 'sdkTag', 's1'], ['/api/release/tarballs', 'tarballs', 't1']] as const) {
      const r = await post(path, own(), JSON.stringify({ env: 'sandbox-dev' }));
      expect(r.status, path).toBe(200);
      expect(JSON.parse(r.body)).toEqual({ ok: true, id });
      expect(calls.at(-1)).toEqual({ act, body: { env: 'sandbox-dev' }, token: 'action-token' });
    }
  });

  it('Build and Check: each path reaches its own action only, with the body and token as sent', async () => {
    const body = JSON.stringify({ env: 'sandbox-dev' });
    const b = await post('/api/contract/build', own(), body);
    expect(b.status).toBe(200);
    expect(JSON.parse(b.body)).toEqual({ ok: true, id: 'b1' });
    expect(calls.at(-1)).toEqual({ act: 'build', body: { env: 'sandbox-dev' }, token: 'action-token' });
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(b.headers[k]).toBe(v);
    const c = await post('/api/contract/check', own(), body);
    expect(JSON.parse(c.body)).toEqual({ ok: true, id: 'c1' });
    expect(calls.at(-1)).toEqual({ act: 'check', body: { env: 'sandbox-dev' }, token: 'action-token' });
  });

  it('Propose, Approve and Execute: each path reaches its own action only, with the body and token as sent', async () => {
    for (const [path, act, id, sent] of [
      ['/api/contract/propose', 'propose', 'p1', { env: 'sandbox-dev', member: 'hana-id-council-a-dev1.testnet' }],
      ['/api/contract/approve', 'approve', 'a1', { env: 'sandbox-dev', member: 'hana-id-council-b-dev1.testnet', proposal: 7 }],
      ['/api/contract/execute', 'execute', 'e1', { env: 'sandbox-dev' }],
    ] as const) {
      const r = await post(path, own(), JSON.stringify(sent));
      expect(r.status, path).toBe(200);
      expect(JSON.parse(r.body)).toEqual({ ok: true, id });
      expect(calls.at(-1)).toEqual({ act, body: sent, token: 'action-token' });
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers[k]).toBe(v);
    }
  });

  it('Build and Check, and Propose, Approve and Execute, are guarded exactly like the deploy actions: a wrong Origin, no token or a stale token is refused', async () => {
    const body = JSON.stringify({ env: 'sandbox-dev' });
    for (const path of ['/api/contract/build', '/api/contract/check', '/api/contract/propose', '/api/contract/approve', '/api/contract/execute']) {
      const before = calls.length;
      const refused: [string, Record<string, string>, number][] = [
        ['another site', { ...own(), origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, 403],
        ['another site, no Sec-Fetch-Site', { ...own(), origin: 'https://evil.example', 'sec-fetch-site': '' }, 403],
        ['another port of 127.0.0.1', { ...own(), origin: 'http://127.0.0.1:1', 'sec-fetch-site': 'same-site' }, 403],
        ['localhost for 127.0.0.1', { ...own(), origin: `http://localhost:${port}` }, 403],
        ['no Origin', (({ origin: _o, ...h }) => h)(own()), 403],
        ['a link or the address bar', { ...own(), 'sec-fetch-site': 'none' }, 403],
        ['a form post (text/plain)', { ...own(), 'content-type': 'text/plain' }, 415],
        ['no cookie', (({ cookie: _c, ...h }) => h)(own()), 401],
        ['another session\'s cookie', { ...own(), cookie: `${cookieName(port)}=${'x'.repeat(43)}` }, 401],
        ['DNS rebinding', { ...own(), host: `rebind.evil.example:${port}` }, 421],
      ];
      for (const [what, headers, status] of refused) {
        const h = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== ''));
        expect((await post(path, h, body)).status, `${path}: ${what}`).toBe(status);
      }
      // A body over 4 KiB or not JSON never reaches the action.
      expect((await post(path, own(), JSON.stringify({ env: 'x'.repeat(BODY_MAX) }))).status).toBe(413);
      expect((await post(path, own(), '{not json')).status).toBe(400);
      expect(calls.length, path).toBe(before);
      // No token, or a stale one (the token of a page loaded before the last start): the action refuses.
      const noToken = (({ [TOKEN_HEADER]: _t, ...h }) => h)(own());
      expect((await post(path, noToken, body)).status, `${path}: no token`).toBe(403);
      expect(calls.at(-1)).toMatchObject({ token: undefined });
      expect((await post(path, { ...own(), [TOKEN_HEADER]: 'action-token-stale' }, body)).status, `${path}: stale token`).toBe(403);
      for (const method of ['GET', 'HEAD']) expect((await raw(port, path, { method, headers: { cookie } })).status, `${path} ${method}`).toBe(405);
    }
  });

  it("an action's refusal is its status and why", async () => {
    const r = await post('/api/deploy/answer', own(), JSON.stringify({ id: 'r1' }));
    expect(r.status).toBe(409);
    expect(JSON.parse(r.body)).toEqual({ error: 'the plan changed since you read it: read the new one' });
    expect((await post('/api/deploy/stop', own(), '{}')).status).toBe(200);
  });

  it('a console without actions is status only: the deploy routes are 404', async () => {
    const s2 = await startConsoleServer({ token: TOKEN, port: 0, data });
    try {
      const c = ((await raw(s2.port, `/?t=${TOKEN}`)).headers['set-cookie'] as string[])[0]!.split(';')[0]!;
      expect((await raw(s2.port, '/api/deploy?env=sandbox-dev', { headers: { cookie: c } })).status).toBe(404);
      for (const path of ['/api/deploy/start', '/api/release/coop', '/api/release/sdk-tag', '/api/release/tarballs', '/api/contract/build', '/api/contract/check']) expect((await raw(s2.port, path, { method: 'POST', headers: { cookie: c, origin: `http://127.0.0.1:${s2.port}`, 'content-type': 'application/json' }, body: '{}' })).status, path).toBe(404);
    } finally {
      await new Promise<void>((r) => s2.server.close(() => r()));
    }
  });
});

describe('a lost run\'s Resume through the server: the step is the server\'s own', () => {
  let server: Server;
  let port: number;
  let cookie: string;
  const ran: { argv: readonly string[]; expect: unknown }[] = [];
  const HEAD = 'c8ff3d79263eba24ea8dbc9bda3382f6966fff92';
  const next: NextActions = { resume: 'pages', checks: true, lost: { line: 'The last deploy stopped without finishing.', recovery: [] }, expect: { head: HEAD, tree: 'b'.repeat(40) } };
  const c = deployController({
    envs: () => ['sandbox-dev'],
    runningElsewhere: () => false,
    next: () => next,
    lockDir: () => tempDir(),
    echo: () => undefined,
    recorder: () => ({ onEvent: () => undefined, log: () => undefined, logDir: () => '/nowhere', id: () => null, finish: () => undefined }) as never,
    deployEnv: async (argv, deps) => (ran.push({ argv, expect: deps?.expect }), 0),
  });
  const actions: ConsoleActions = { state: (env) => ({ ...c.state(env), next: publicNext(next) }), start: c.start, answer: c.answer, stop: c.stop, build: (b, t) => c.startContract('contract-prepare', b, t), check: (b, t) => c.startContract('contract-verify', b, t), propose: (b, t) => c.startSigning('contract-propose', b, t), approve: (b, t) => c.startSigning('contract-approve', b, t), execute: (b, t) => c.startSigning('contract-execute', b, t), coop: (b, t) => c.startRelease('coop-canary', b, t), sdkTag: (b, t) => c.startRelease('sdk-tag', b, t), tarballs: (b, t) => c.startRelease('sdk-tarballs', b, t) };
  const data: ConsoleData = { envs: () => ['sandbox-dev'], landed: async () => ({}), wrangler: async () => ({}), contract: async () => ({}), runs: async () => ({}), log: async () => [] };
  beforeAll(async () => {
    const s = await startConsoleServer({ token: TOKEN, port: 0, data, actions });
    server = s.server;
    port = s.port;
    cookie = ((await raw(port, `/?t=${TOKEN}`)).headers['set-cookie'] as string[])[0]!.split(';')[0]!;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  const headers = () => ({ cookie, origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', [TOKEN_HEADER]: c.state('sandbox-dev').token });

  it('the page never gets the commit binding; a crafted step is refused, a crafted commit ignored', async () => {
    const page = (await raw(port, '/api/deploy?env=sandbox-dev', { headers: { cookie } })).body;
    expect(JSON.parse(page).next).toEqual({ resume: 'pages', checks: true, lost: { line: 'The last deploy stopped without finishing.', recovery: [] } });
    expect(page).not.toContain(HEAD);
    for (const from of ['files', 'api', 'check', 'pages --only api', 'install']) {
      const r = await raw(port, '/api/deploy/start', { method: 'POST', headers: headers(), body: JSON.stringify({ env: 'sandbox-dev', kind: 'resume', from }) });
      expect(r.status, from).toBe(from === 'pages --only api' || from === 'install' ? 400 : 409);
    }
    expect(ran).toEqual([]);
    const ok = await raw(port, '/api/deploy/start', { method: 'POST', headers: headers(), body: JSON.stringify({ env: 'sandbox-dev', kind: 'resume', from: 'pages', expect: { head: 'f'.repeat(40), tree: 'f'.repeat(40) }, head: 'f'.repeat(40) }) });
    expect(ok.status).toBe(200);
    await c.idle();
    expect(ran).toEqual([{ argv: ['sandbox-dev', '--strict', '--from', 'pages'], expect: { head: HEAD, tree: 'b'.repeat(40) } }]);
  });
});
