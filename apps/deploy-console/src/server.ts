// The deploy console's HTTP server (D1086; phase 2's buttons, D1094): on 127.0.0.1 only.
//
// What keeps the local port as safe as the terminal:
//   - it listens on 127.0.0.1 only (never 0.0.0.0 or ::), and answers only a Host of 127.0.0.1:<port> or
//     localhost:<port>: a page on another site that points a name of its own at 127.0.0.1 (DNS rebinding) is refused;
//   - a random token per start, in the link the command prints once on its terminal, good once (PR 441's review, L7):
//     the first request with it gets an HttpOnly, SameSite=Strict cookie holding a new random session value (the
//     cookie's name has the port in it: browsers don't keep cookies apart by port) and a redirect to a link without
//     the token; the link then works no more, and every other request needs that cookie, compared in constant time.
//     The server logs no request, so the token is nowhere else;
//   - a cross-site Origin or Sec-Fetch-Site is refused (another site's page can't read or trigger anything), and any
//     method but GET and HEAD gets 405, except a POST to the actions (ACTION_PATHS: the deploy's start, answer and
//     stop, the release steps (COOP check, SDK tag, tarballs), the contract's Build and Check, and its Propose, Approve
//     and Execute, which sign only in a console started with --sign);
//   - a POST must also name this origin (Origin, required) and, when the browser says, come from it (Sec-Fetch-Site
//     same-origin), be JSON (application/json, which a form or another site's simple request can't send), at most 4 KiB,
//     and carry a token in x-deploy-console-token that only this origin's page can read: the console's action token to
//     start (a new one after each start; a release step, Build and Check are starts), the run's own token to answer or stop. The deploy layer (./deploy.ts) checks
//     the tokens, that the answer is to the question waiting and its plan's code, one run at a time, and the env from
//     the fixed list; the page's input never reaches a shell (every command is an argv array);
//   - a strict CSP (scripts, styles and fonts from this origin only; no inline script; no frames), nosniff, no
//     referrer, no caching;
//   - static files from a fixed list, read at start; the brand's stylesheets and fonts from packages/brand (D772).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redact } from '@hana-id/scripts/lib/run-record.ts';
import type { ActionResult } from './deploy.ts';

export const HOST = '127.0.0.1';
export const TOKEN_PARAM = 't';
export const cookieName = (port: number): string => `hana_deploy_console_${port}`;

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

/** What the routes read; each takes an env the console knows (checked before) and returns JSON-able data. */
export interface ConsoleData {
  envs: () => string[];
  landed: (env: string) => Promise<unknown>;
  wrangler: (env: string) => Promise<unknown>;
  contract: (env: string) => Promise<unknown>;
  runs: (env: string) => Promise<unknown>;
  log: (env: string, run: string, log: string) => Promise<string[]>;
  /** The Release panel (read only; not per env). It runs gh, so a GET only. */
  release?: () => Promise<unknown>;
}

/** The actions: the only POSTs, each with a JSON body and a token. The release steps, Build and Check, and the signing steps are runs of the deploy's one slot. */
export const ACTION_PATHS = ['/api/deploy/start', '/api/deploy/answer', '/api/deploy/stop', '/api/release/coop', '/api/release/sdk-tag', '/api/release/tarballs', '/api/contract/build', '/api/contract/check', '/api/contract/propose', '/api/contract/approve', '/api/contract/execute'] as const;
type ActionPath = (typeof ACTION_PATHS)[number];
/** The header carrying an action's token. */
export const TOKEN_HEADER = 'x-deploy-console-token';
/** The largest action body read. */
export const BODY_MAX = 4096;

/** The deploy actions the routes call (./deploy.ts deployController): each checks its own token. */
export interface ConsoleActions {
  state: (env: string) => unknown;
  start: (body: unknown, token: string | undefined) => ActionResult;
  answer: (body: unknown, token: string | undefined) => ActionResult;
  stop: (body: unknown, token: string | undefined) => ActionResult;
  /** The COOP check in the one slot (the action token, like start). */
  coop: (body: unknown, token: string | undefined) => ActionResult;
  /** The SDK tag in the one slot (the action token, like start; it asks before it pushes). */
  sdkTag: (body: unknown, token: string | undefined) => ActionResult;
  /** The SDK tarballs in the one slot (the action token, like start). */
  tarballs: (body: unknown, token: string | undefined) => ActionResult;
  /** contract:prepare in the one slot (the action token, like start). */
  build: (body: unknown, token: string | undefined) => ActionResult;
  /** contract:verify in the one slot (the action token, like start). */
  check: (body: unknown, token: string | undefined) => ActionResult;
  /** contract:propose, contract:approve, contract:execute in the one slot (the action token; refused without --sign). */
  propose: (body: unknown, token: string | undefined) => ActionResult;
  approve: (body: unknown, token: string | undefined) => ActionResult;
  execute: (body: unknown, token: string | undefined) => ActionResult;
}

/** Each action path's action. */
const ACTION_OF: Readonly<Record<ActionPath, keyof Omit<ConsoleActions, 'state'>>> = {
  '/api/deploy/start': 'start',
  '/api/deploy/answer': 'answer',
  '/api/deploy/stop': 'stop',
  '/api/release/coop': 'coop',
  '/api/release/sdk-tag': 'sdkTag',
  '/api/release/tarballs': 'tarballs',
  '/api/contract/build': 'build',
  '/api/contract/check': 'check',
  '/api/contract/propose': 'propose',
  '/api/contract/approve': 'approve',
  '/api/contract/execute': 'execute',
};

export interface GuardRequest {
  /** The path, without the query (a POST is allowed on ACTION_PATHS only). */
  path?: string;
  method: string | undefined;
  host: string | undefined;
  origin: string | undefined;
  secFetchSite: string | undefined;
  cookie: string | undefined;
}

export type GuardResult = { ok: true } | { ok: false; status: number; why: string };

/** The origins this server is: http://127.0.0.1:<port> and http://localhost:<port>. */
const ownHosts = (port: number): string[] => [`${HOST}:${port}`, `localhost:${port}`];

/** A cookie's value from a Cookie header, or null. */
export function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** Constant-time comparison of a given token with this start's. */
export function tokenMatches(given: string | null | undefined, token: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The checks every request passes before any route: method, Host, Origin, Sec-Fetch-Site (not the cookie or a token: see
 * the routes). A POST, on the deploy actions only, must name this origin (exactly its Host) and may not come from a link
 * or the address bar (Sec-Fetch-Site none).
 */
export function guard(r: GuardRequest, port: number): GuardResult {
  const action = r.method === 'POST' && (ACTION_PATHS as readonly string[]).includes(r.path ?? '');
  if (r.method !== 'GET' && r.method !== 'HEAD' && !action) return { ok: false, status: 405, why: 'GET and HEAD only, and POST to the deploy actions' };
  if (!r.host || !ownHosts(port).includes(r.host.toLowerCase())) return { ok: false, status: 421, why: 'this server answers only 127.0.0.1 and localhost on its own port' };
  if (r.origin !== undefined && !ownHosts(port).map((h) => `http://${h}`).includes(r.origin.toLowerCase())) return { ok: false, status: 403, why: 'cross-origin request refused' };
  if (action && r.origin === undefined) return { ok: false, status: 403, why: 'a request that changes something must come from this page' };
  // A POST's Origin is exactly the address it was sent to (http://127.0.0.1:<port> with that Host, localhost with localhost).
  if (action && r.origin!.toLowerCase() !== `http://${r.host.toLowerCase()}`) return { ok: false, status: 403, why: 'a request that changes something must come from this page' };
  if (r.secFetchSite !== undefined && r.secFetchSite !== 'same-origin' && (action || r.secFetchSite !== 'none')) return { ok: false, status: 403, why: 'cross-site request refused' };
  return { ok: true };
}

/** A request's body, up to `max` bytes; null when it is longer (the rest is not read). */
function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (b: Buffer) => {
      size += b.length;
      if (size > max) {
        over = true;
        req.pause();
        resolve(null);
        return;
      }
      chunks.push(b);
    });
    req.on('end', () => {
      if (!over) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

interface StaticFile {
  type: string;
  body: Buffer;
}

const HERE = dirname(fileURLToPath(import.meta.url));
export const PUBLIC_DIR = join(HERE, '..', 'public');
export const BRAND_DIR = join(HERE, '..', '..', '..', 'packages', 'brand');

/** The static files, by path: a fixed list, read once. */
export function staticFiles(publicDir = PUBLIC_DIR, brandDir = BRAND_DIR): Map<string, StaticFile> {
  const files = new Map<string, StaticFile>();
  const add = (path: string, file: string, type: string) => files.set(path, { type, body: readFileSync(file) });
  add('/', join(publicDir, 'index.html'), 'text/html; charset=utf-8');
  add('/app.js', join(publicDir, 'app.js'), 'text/javascript; charset=utf-8');
  add('/render.js', join(publicDir, 'render.js'), 'text/javascript; charset=utf-8');
  add('/app.css', join(publicDir, 'app.css'), 'text/css; charset=utf-8');
  for (const f of ['tokens.css', 'components.css', 'fonts.css']) add(`/brand/${f}`, join(brandDir, f), 'text/css; charset=utf-8');
  for (const f of readdirSync(join(brandDir, 'fonts'))) if (/^[a-z0-9-]+\.woff2$/u.test(f)) add(`/brand/fonts/${f}`, join(brandDir, 'fonts', f), 'font/woff2');
  return files;
}

export interface ConsoleServerOptions {
  token: string;
  /** 0: any free port. */
  port: number;
  data: ConsoleData;
  /** The deploy buttons; without them the console is status only (every action path is 404). */
  actions?: ConsoleActions;
  files?: Map<string, StaticFile>;
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}, head = false): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': type, 'content-length': String(Buffer.byteLength(body)), ...extra });
  res.end(head ? undefined : body);
}

const json = (res: ServerResponse, status: number, v: unknown, head = false) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(v), {}, head);

const USED_PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Deploy console</title></head><body><p>This link was used already. Open the console in the tab you opened first, or stop <code>pnpm deploy:console</code> (Ctrl-C) and start it again for a new link.</p></body></html>`;

const UNAUTH_PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Deploy console</title></head><body><p>Open the link that <code>pnpm deploy:console</code> printed in your terminal.</p></body></html>`;

/** Starts the server on 127.0.0.1; resolves with it and its port once it listens. */
export function startConsoleServer(o: ConsoleServerOptions): Promise<{ server: Server; port: number }> {
  if (o.token.length < 32) throw new Error('the token is too short');
  const files = o.files ?? staticFiles();
  let port = o.port;
  /** The cookie's value, made when the start link is used (once). */
  let session: string | null = null;
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const head = req.method === 'HEAD';
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${HOST}:${port}`);
    } catch {
      return send(res, 400, 'text/plain; charset=utf-8', 'bad request\n', {}, head);
    }
    const g = guard({ path: url.pathname, method: req.method, host: req.headers.host, origin: req.headers.origin, secFetchSite: req.headers['sec-fetch-site'] as string | undefined, cookie: req.headers.cookie }, port);
    if (!g.ok) return send(res, g.status, 'text/plain; charset=utf-8', `${g.why}\n`, g.status === 405 ? { allow: 'GET, HEAD' } : {}, head);
    const name = cookieName(port);
    // The link the command printed: swap its token for the cookie, and drop it from the address bar.
    const given = url.searchParams.get(TOKEN_PARAM);
    if (url.pathname === '/' && given !== null) {
      if (!tokenMatches(given, o.token)) return send(res, 401, 'text/html; charset=utf-8', UNAUTH_PAGE, {}, head);
      if (session !== null) return send(res, 401, 'text/html; charset=utf-8', USED_PAGE, {}, head);
      session = randomBytes(32).toString('base64url');
      const env = url.searchParams.get('env');
      const to = env && o.data.envs().includes(env) ? `/?env=${env}` : '/';
      return send(res, 303, 'text/plain; charset=utf-8', '', { location: to, 'set-cookie': `${name}=${session}; HttpOnly; SameSite=Strict; Path=/` }, head);
    }
    if (session === null || !tokenMatches(cookieValue(req.headers.cookie, name), session)) {
      return url.pathname.startsWith('/api/') ? json(res, 401, { error: 'open the link the command printed' }, head) : send(res, 401, 'text/html; charset=utf-8', UNAUTH_PAGE, {}, head);
    }
    if (req.method === 'POST') {
      // Only an action path gets here (guard), from this origin, with the cookie.
      if (!o.actions) return json(res, 404, { error: 'not found' });
      const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (type !== 'application/json') return json(res, 415, { error: 'send JSON' });
      const raw = await readBody(req, BODY_MAX);
      if (raw === null) {
        // The rest of the body is never read: the connection closes once the answer is out.
        res.on('finish', () => req.destroy());
        return send(res, 413, 'application/json; charset=utf-8', JSON.stringify({ error: 'too large' }), { connection: 'close' });
      }
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return json(res, 400, { error: 'send JSON' });
      }
      const given = req.headers[TOKEN_HEADER];
      const token = typeof given === 'string' ? given : undefined;
      const r = o.actions[ACTION_OF[url.pathname as ActionPath]](body, token);
      return r.ok ? json(res, 200, r) : json(res, r.status, { error: r.why });
    }
    if ((ACTION_PATHS as readonly string[]).includes(url.pathname)) return send(res, 405, 'text/plain; charset=utf-8', '', { allow: 'POST' }, head);
    const file = files.get(url.pathname);
    if (file) return send(res, 200, file.type, file.body, {}, head);
    if (!url.pathname.startsWith('/api/')) return send(res, 404, 'text/plain; charset=utf-8', 'not found\n', {}, head);

    if (url.pathname === '/api/envs') return json(res, 200, { envs: o.data.envs() }, head);
    if (url.pathname === '/api/release') {
      const read = o.data.release;
      if (!read) return json(res, 404, { error: 'not found' }, head);
      // It runs gh: only on a GET, the page's own read, never on a HEAD.
      if (head) return send(res, 405, 'text/plain; charset=utf-8', '', { allow: 'GET' }, true);
      try {
        return json(res, 200, await read(), head);
      } catch (e) {
        return json(res, 500, { error: redact((e as Error).message ?? 'failed').slice(0, 300) }, head);
      }
    }
    const env = url.searchParams.get('env') ?? '';
    if (!o.data.envs().includes(env)) return json(res, 400, { error: 'unknown env' }, head);
    try {
      switch (url.pathname) {
        case '/api/landed':
          return json(res, 200, await o.data.landed(env), head);
        case '/api/wrangler':
          // It runs wrangler (PR 441's review, L4): only on a GET, the page's button, never on a HEAD.
          if (head) return send(res, 405, 'text/plain; charset=utf-8', '', { allow: 'GET' }, true);
          return json(res, 200, await o.data.wrangler(env), head);
        case '/api/contract':
          return json(res, 200, await o.data.contract(env), head);
        case '/api/runs':
          return json(res, 200, await o.data.runs(env), head);
        case '/api/deploy':
          if (!o.actions) return json(res, 404, { error: 'not found' }, head);
          return json(res, 200, await o.actions.state(env), head);
        case '/api/log': {
          const run = url.searchParams.get('run') ?? '';
          const log = url.searchParams.get('log') ?? '';
          let lines: string[];
          try {
            lines = await o.data.log(env, run, log);
          } catch {
            return json(res, 404, { error: 'no such log' }, head);
          }
          return json(res, 200, { lines }, head);
        }
        default:
          return json(res, 404, { error: 'not found' }, head);
      }
    } catch (e) {
      return json(res, 500, { error: redact((e as Error).message ?? 'failed').slice(0, 300) }, head);
    }
  };
  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, 'text/plain; charset=utf-8', 'failed\n');
      else res.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, HOST, () => {
      server.off('error', reject);
      port = (server.address() as AddressInfo).port;
      resolve({ server, port });
    });
  });
}
