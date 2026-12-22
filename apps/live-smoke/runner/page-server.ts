// The page server: the built test calls page, on the loopback only (127.0.0.1 and ::1), port 5176 (the test app's only
// origin is http://localhost:5176). GET and HEAD of the build's own files; nothing else.
import { randomUUID } from 'node:crypto';
import { createServer, type RequestListener, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { LIVE_SMOKE_PORT } from '../src/config.ts';

const TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
});

export interface PageServer {
  /** `http://localhost:<port>`: the page's origin. */
  origin: string;
  /** The addresses it listens on: 127.0.0.1, and ::1 where this machine has it. */
  hosts: readonly string[];
  port: number;
  /** This server's own mark, sent as SERVER_ID_HEADER with every answer: the runner checks it on the page it loads. */
  id: string;
  close(): Promise<void>;
}

export const SERVER_ID_HEADER = 'x-live-smoke-server';

/** What `localhost` can mean to a browser: both, IPv6 first in Chromium. */
const LOOPBACKS = ['127.0.0.1', '::1'] as const;

const CONNECT_MS = 1_000;

/** Whether anything accepts a connection on `host`:`port`; no answer in CONNECT_MS counts as something there. */
function answers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (yes: boolean) => {
      socket.destroy();
      resolve(yes);
    };
    socket.setTimeout(CONNECT_MS, () => done(true));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** Throws when anything already answers on localhost:`port`, over IPv4 or IPv6 (the browser could load that instead). */
export async function assertPortFree(port: number): Promise<void> {
  const taken: string[] = [];
  for (const host of LOOPBACKS) if (await answers(host, port)) taken.push(host === '::1' ? `[::1]:${port}` : `${host}:${port}`);
  if (taken.length) throw new Error(`something already answers on localhost:${port} (${taken.join(' and ')}), so the browser could load that instead of the run's page: stop it first (often a \`live-smoke dev\` left running)`);
}

/**
 * The run's page: nothing on the port before the build starts, then `build` into a new folder of this run's own under
 * `parent`, then the server on both loopbacks. The folder goes when the server closes, or when either step fails.
 */
export async function openRunPage(build: (dir: string) => Promise<void>, parent: string, port: number = LIVE_SMOKE_PORT): Promise<PageServer> {
  await assertPortFree(port);
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'live-smoke-run-'));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  try {
    await build(dir);
    const server = await startPageServer(dir, port);
    return { ...server, close: () => server.close().finally(remove) };
  } catch (e) {
    remove();
    throw e;
  }
}

const listen = (server: Server, port: number, host: string): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

const closed = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

/**
 * Serves `dir` on localhost:`port` (0: a free port, for tests): 127.0.0.1 and ::1, so no other server can be the one
 * `localhost` finds. A machine without ::1 gets 127.0.0.1 alone; a port taken on either is refused.
 */
export async function startPageServer(dir: string, port: number = LIVE_SMOKE_PORT): Promise<PageServer> {
  if (port !== 0) await assertPortFree(port);
  const id = randomUUID();
  const root = normalize(dir.endsWith(sep) ? dir : dir + sep);
  const handler: RequestListener = (req, res) => {
    res.setHeader(SERVER_ID_HEADER, id);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const file = normalize(join(root, path === '/' ? 'index.html' : path));
    if (!file.startsWith(root) || path.includes('\0')) {
      res.writeHead(404).end();
      return;
    }
    readFile(file).then(
      (body) => {
        res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : body);
      },
      () => res.writeHead(404).end(),
    );
  };
  // A free port on IPv4 can be taken on IPv6: a few tries when the port is ours to choose.
  for (let tries = port === 0 ? 5 : 1; ; tries -= 1) {
    const v4 = createServer(handler);
    await listen(v4, port, '127.0.0.1');
    const bound = (v4.address() as AddressInfo).port;
    const v6 = createServer(handler);
    const servers = [v4];
    try {
      await listen(v6, bound, '::1');
      servers.push(v6);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EADDRNOTAVAIL' && code !== 'EAFNOSUPPORT') {
        await closed(v4);
        if (code === 'EADDRINUSE' && tries > 1) continue;
        throw e;
      }
    }
    return {
      hosts: servers.map((s) => (s.address() as AddressInfo).address),
      origin: `http://localhost:${bound}`,
      port: bound,
      id,
      close: async () => void (await Promise.all(servers.map(closed))),
    };
  }
}
