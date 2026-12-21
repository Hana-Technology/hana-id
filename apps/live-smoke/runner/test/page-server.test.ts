import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_SMOKE_PORT } from '../../src/config.ts';
import { startPageServer, type PageServer } from '../page-server.ts';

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
  it('listens on 127.0.0.1 only: not on every interface, not on ::1', () => {
    expect(server.host).toBe('127.0.0.1');
  });
  it('defaults to port 5176, the test app\'s only origin', () => {
    expect(LIVE_SMOKE_PORT).toBe(5176);
    expect(startPageServer.length).toBe(1);
  });
});
