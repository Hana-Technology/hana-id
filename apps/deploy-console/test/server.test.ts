// The server's guards (D1086): 127.0.0.1 only, its own Host only, no cross-site request, GET and HEAD only, the
// start token swapped for an HttpOnly SameSite=Strict cookie, strict headers, a fixed list of files.
import { request } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ConsoleData, SECURITY_HEADERS, cookieName, cookieValue, guard, startConsoleServer, staticFiles, tokenMatches } from '../src/server.ts';

const TOKEN = 'k'.repeat(20) + 'Q7xZ_2-abcDEFghiJKLmn';
/** A made-up database password, built here so no fake is written in this file (.gitleaks.toml). */
const DB_PW = ['npg', 'Secret12345'].join('_');

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** A raw request, so Host and the other headers are exactly as given. */
function raw(port: number, path: string, o: { method?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: o.method ?? 'GET', headers: { host: `127.0.0.1:${port}`, ...o.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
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
});

describe('staticFiles', () => {
  it('is a fixed list: the page, its script, render module and styles, the brand styles and woff2 fonts only', () => {
    const paths = [...staticFiles().keys()];
    expect(paths.filter((p) => !p.startsWith('/brand/fonts/'))).toEqual(['/', '/app.js', '/render.js', '/app.css', '/brand/tokens.css', '/brand/components.css', '/brand/fonts.css']);
    for (const p of paths.filter((x) => x.startsWith('/brand/fonts/'))) expect(p).toMatch(/^\/brand\/fonts\/[a-z0-9-]+\.woff2$/u);
  });
});
