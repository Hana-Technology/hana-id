import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_SMOKE_PORT } from '../../src/config.ts';
import { assertPortFree, openRunPage, SERVER_ID_HEADER, startPageServer, type PageServer } from '../page-server.ts';

/** A raw request (fetch would normalise `..` away before it is sent). */
function raw(port: number, method: string, path: string): Promise<{ status: number; type: string | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, type: res.headers['content-type'], body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Whether this machine has ::1 (some CI containers don't). */
const IPV6 = await new Promise<boolean>((resolve) => {
  const s = createServer();
  s.once('error', () => resolve(false));
  s.listen(0, '::1', () => s.close(() => resolve(true)));
});

/** Another server on one loopback, as a `live-smoke dev` left running is (Vite listens on what `localhost` resolves to). */
async function otherServer(host: string): Promise<{ port: number; close(): Promise<void> }> {
  const s = createServer((_req, res) => res.end('the dev page'));
  await new Promise<void>((resolve) => s.listen(0, host, () => resolve()));
  return { port: (s.address() as AddressInfo).port, close: () => new Promise((resolve) => s.close(() => resolve())) };
}

describe('a port something already answers on', () => {
  it.each([['127.0.0.1', '127.0.0.1'], ...(IPV6 ? [['::1', '[::1]'], ['::', '[::1]']] : [])])('on %s: refused before the build, naming where', async (host, shown) => {
    const other = await otherServer(host as string);
    try {
      let built = 0;
      const start = openRunPage(async () => void (built += 1), tmpdir(), other.port);
      await expect(start).rejects.toThrow(`something already answers on localhost:${other.port}`);
      await expect(start).rejects.toThrow(`${shown}:${other.port}`);
      expect(built).toBe(0);
      await expect(startPageServer(tmpdir(), other.port)).rejects.toThrow(/already answers/u);
    } finally {
      await other.close();
    }
  });

  it.runIf(IPV6)('taken while the page was being built: still refused, and 127.0.0.1 is let go', async () => {
    const free = await otherServer('127.0.0.1');
    await free.close();
    let late: ReturnType<typeof createServer> | undefined;
    const build = () => new Promise<void>((resolve) => (late = createServer().listen(free.port, '::1', () => resolve())));
    await expect(openRunPage(build, tmpdir(), free.port)).rejects.toThrow(/already answers/u);
    await new Promise<void>((resolve) => late?.close(() => resolve()));
    await expect(assertPortFree(free.port)).resolves.toBeUndefined();
  });

  it('a free port: built once, then served, and let go on close', async () => {
    const free = await otherServer('127.0.0.1');
    await free.close();
    let built = 0;
    const server = await openRunPage(async () => void (built += 1), tmpdir(), free.port);
    expect([built, server.port]).toEqual([1, free.port]);
    await server.close();
    await new Promise<void>((resolve) => connect(free.port, '127.0.0.1').once('error', () => resolve()));
  });

  it('two runs starting together build into folders of their own; each removes only its own', { retry: 0 }, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'lsr-runs-'));
    const [p1, p2] = [await otherServer('127.0.0.1'), await otherServer('127.0.0.1')];
    await Promise.all([p1.close(), p2.close()]);
    const build = (text: string) => async (dir: string) => writeFileSync(join(dir, 'index.html'), text);
    const [a, b] = await Promise.all([openRunPage(build('run a'), parent, p1.port), openRunPage(build('run b'), parent, p2.port)]);
    expect(readdirSync(parent)).toHaveLength(2);
    expect(await (await fetch(a.origin)).text()).toBe('run a');
    await a.close();
    expect(readdirSync(parent)).toHaveLength(1);
    expect(await (await fetch(b.origin)).text()).toBe('run b');
    await b.close();
    await expect(openRunPage(() => Promise.reject(new Error('no build')), parent, p1.port)).rejects.toThrow('no build');
    expect(readdirSync(parent)).toEqual([]);
  });

  it('the runner starts its page through that check, and a refusal exits 3', () => {
    const main = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');
    expect(main).toMatch(/server = await openRunPage\(\(dir\) => buildRunPage\(args\.env, dir\), RUN_PAGES_DIR\);\n {2}\} catch \(e\) \{\n.*\n {4}return EXIT\.refused;/u);
    expect(main).toContain('pageServerId: server.id');
  });
});

describe('the page server', () => {
  let server: PageServer;
  let outside: string;
  beforeAll(async () => {
    const parent = mkdtempSync(join(tmpdir(), 'lsr-page-'));
    const dir = join(parent, 'site');
    mkdirSync(join(dir, 'assets'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<!doctype html><p>page</p>');
    writeFileSync(join(dir, 'assets', 'app.js'), 'export {};');
    outside = join(parent, 'secret.txt');
    writeFileSync(outside, 'outside');
    server = await startPageServer(dir, 0);
  });
  afterAll(() => server.close());

  it('serves the page at / and its files, with their types, on localhost', async () => {
    expect(server.origin).toBe(`http://localhost:${server.port}`);
    expect(await raw(server.port, 'GET', '/')).toMatchObject({ status: 200, type: 'text/html; charset=utf-8', body: '<!doctype html><p>page</p>' });
    expect(await raw(server.port, 'GET', '/assets/app.js')).toMatchObject({ status: 200, type: 'text/javascript; charset=utf-8' });
    expect(await raw(server.port, 'HEAD', '/')).toMatchObject({ status: 200, body: '' });
  });
  it('nothing outside its folder, nothing missing, no other method', async () => {
    expect((await raw(server.port, 'GET', '/../secret.txt')).status).toBe(404);
    expect((await raw(server.port, 'GET', '/%2e%2e/secret.txt')).status).toBe(404);
    expect((await raw(server.port, 'GET', '/..%2f..%2fsecret.txt')).status).toBe(404);
    expect((await raw(server.port, 'GET', '/assets/..%2f..%2fsecret.txt')).status).toBe(404);
    expect((await raw(server.port, 'GET', '/assets/%2e%2e%2f%2e%2e%2fsecret.txt')).status).toBe(404);
    expect((await raw(server.port, 'GET', '/index.html%00.js')).status).toBe(404);
    expect((await raw(server.port, 'GET', '/nope.js')).status).toBe(404);
    expect((await raw(server.port, 'POST', '/')).status).toBe(405);
  });
  it('listens on both loopbacks and no other interface: whichever `localhost` means, it is this server', async () => {
    expect(server.hosts).toEqual(IPV6 ? ['127.0.0.1', '::1'] : ['127.0.0.1']);
    if (IPV6) expect(await (await fetch(`http://[::1]:${server.port}/`)).text()).toBe('<!doctype html><p>page</p>');
  });
  it('marks every answer as its own, with a mark no other server has', async () => {
    const res = await fetch(`${server.origin}/`);
    expect(res.headers.get(SERVER_ID_HEADER)).toBe(server.id);
    const other = await startPageServer(tmpdir(), 0);
    await other.close();
    expect(other.id).not.toBe(server.id);
  });
  it('defaults to port 5176, the test app\'s only origin', () => {
    expect(LIVE_SMOKE_PORT).toBe(5176);
    expect(startPageServer.length).toBe(1);
  });
});
