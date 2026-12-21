// No live network in the unit tests (docs/operations.md "CI and git", "No live network in the unit tests"). Tests
// answer every outside call from a fake or a recording; a test that reaches a real host by mistake spends a public
// provider's per-IP allowance (dRPC's free tier rate-limited the office IP on 2026-12-21, during runs on two machines)
// and depends on that host being up.
//
// Two guards, one per kind of pool. Both refuse every host but the loopback, and a refusal FAILS the test or the run
// even when the code under test caught the error (a library that retries or falls back would otherwise hide it):
//   - Node pools: NETWORK_GUARD (scripts/vitest-network-setup.mjs) is the first `setupFiles` entry. In each test
//     worker it makes `fetch`, `net` / `tls` connections, `http(s).request` / `get`, `dns` (lookup, lookupService, reverse,
//     every resolve, the Resolver class and the promise API) and `dgram` sends refuse, and an `afterEach` (and
//     `afterAll`, for a hook's or a module's call) fails the test during which anything was refused.
//   - workerd pools (@cloudflare/vitest-plugin): the Worker's fetches never pass through Node's modules, so each
//     Worker (miniflare's own and every entry of `workers:`: miniflare passes neither on) gets
//     `outboundService: refuseOutbound` in its miniflare options, and the config names NETWORK_TEARDOWN in
//     `globalSetup`. refuseOutbound runs in vitest's main process: it answers a refused fetch with a 502 and keeps the
//     refusal on `globalThis`; the teardown fails the run (exit 1) and lists them. workerd can't say which test file
//     made the call, so the list names the URL only.
//
// `*.invalid` (RFC 6761: never resolves, anywhere) is refused too, before any DNS query, but not counted as a leak:
// a test binds an RPC to `https://rpc.test.invalid` to mean "this RPC is down". Before the guard such a fetch failed
// at DNS; now it gets the 502 (workerd) or the refusal error (Node), which the code under test takes as the same
// failure.
//
// The opt-out: a test file that genuinely needs a network goes in NETWORK_ALLOWED (its path from the repo root), with
// the reason beside it. Node pools only: workerd's outbound service can't tell which file a fetch came from. None is
// listed: the probes that read real chains are scripts a person runs, not tests.
//
// Not covered:
//   - workerd's sockets (`connect()` from `cloudflare:sockets`, which `pg` uses for a Hyperdrive binding): miniflare's
//     outbound service sees fetches only. scripts/test/vitest-network-coverage.test.ts checks instead that every
//     Postgres connection string in a workerd suite's config and tests names the loopback.
//   - child processes a test starts and `worker_threads` Workers: each gets a fresh, unguarded Node.
//   - `net.connect` given its own `lookup` that maps a loopback name to another address.
//   - Playwright's browsers (their routes answer the stack's hosts) and the Rust sandbox lanes (a local near-sandbox).
//
// No dependencies beyond Node's standard library, as scripts/vitest-retry.mjs: a config imports this file, so it never
// imports vitest. A change here runs every package in verify (VERIFY_FILES).
import { appendFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

/** The setup file for a Node pool's `setupFiles` (first, so it is in place before any other setup file runs). */
export const NETWORK_GUARD = join(HERE, 'vitest-network-setup.mjs');
/** The global setup for a workerd pool's `globalSetup`: fails the run when refuseOutbound refused anything. */
export const NETWORK_TEARDOWN = join(HERE, 'vitest-network-teardown.mjs');

/** Test files (from the repo root) that may reach a live host, each with its reason. Node pools only. Empty. */
export const NETWORK_ALLOWED = Object.freeze(/** @type {Record<string, string>} */ ({}));

/** The key on `globalThis` where this process keeps its refusals (shared by every bundled copy of this module). */
export const REFUSALS_KEY = '__hanaNetworkRefusals';

/**
 * Whether `host` is this machine: `localhost` (a trailing dot allowed), any 127.0.0.0/8 address, ::1 (in any
 * spelling), an IPv4-mapped loopback (`::ffff:127.0.0.1`, `::ffff:7f00:1`), or the unspecified address (0.0.0.0, ::).
 * A missing host is Node's default, localhost. Anything else, `127.999.1.1` and `app.localhost` included, is not:
 * a name other than localhost goes to the resolver.
 *
 * @param {string | null | undefined} host
 */
export function isLoopback(host) {
  if (host === undefined || host === null) return true;
  let h = String(host).trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (h === '' || h === 'localhost') return true;
  const kind = net.isIP(h);
  if (kind === 4) return h.startsWith('127.') || h === '0.0.0.0';
  if (kind !== 6) return false;
  // The URL parser writes every IPv6 spelling one way (`0::1` is `::1`; `::ffff:127.0.0.1` is `::ffff:7f00:1`).
  const v6 = new URL(`http://[${h.replace(/%.*$/u, '')}]/`).hostname.slice(1, -1);
  if (v6 === '::1' || v6 === '::') return true;
  const mapped = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/u.exec(v6);
  return mapped !== null && mapped[1].padStart(4, '0').startsWith('7f');
}

/** Whether `host` is under `.invalid` (RFC 6761): refused, but not a leak (see above). */
export function isInvalidName(host) {
  if (typeof host !== 'string') return false;
  const h = host.toLowerCase().replace(/\.$/u, '');
  return h === 'invalid' || h.endsWith('.invalid');
}

/** The test file vitest is running in this worker, from the repo root (null outside a vitest worker). */
export function currentTestFile() {
  const w = /** @type {any} */ (globalThis).__vitest_worker__;
  const file = w?.filepath ?? w?.current?.file?.filepath;
  return typeof file === 'string' ? relative(REPO, file) : null;
}

/** This process's refusals so far (the leaks only: `.invalid` is not kept). */
export function refusals() {
  const g = /** @type {any} */ (globalThis);
  g[REFUSALS_KEY] ??= [];
  return /** @type {{ what: string, host: string, file: string | null }[]} */ (g[REFUSALS_KEY]);
}

/**
 * Notes a refused call: kept on `globalThis` (unless `.invalid`) and, with HANA_TEST_NETWORK_LOG=<path>, written there
 * as one JSON line: the host, what was refused (for a fetch its method, origin and path, never a query), the test file
 * (null in workerd), whether it counts as a leak, the pid and a short stack.
 * Returns the error the refused call gets: it names the host, so the test that leaked is plain from its failure.
 *
 * @param {string} what
 * @param {string} host
 */
export function refusal(what, host) {
  const file = currentTestFile();
  const leak = !isInvalidName(host);
  if (leak) refusals().push({ what, host, file });
  const path = process.env.HANA_TEST_NETWORK_LOG;
  if (path) {
    try {
      appendFileSync(path, `${JSON.stringify({ host, what, file, leak, pid: process.pid, stack: new Error().stack?.split('\n').slice(3, 9).map((l) => l.trim()) })}\n`);
    } catch {
      // a log that can't be written never changes the refusal
    }
  }
  const e = new Error(`no live network in tests (scripts/vitest-network.mjs): ${what} to ${host} refused; answer it with a fake or a recording`);
  /** @type {any} */ (e).code = 'ECONNREFUSED';
  return e;
}

/**
 * A loopback request passed on as it came: the method, the headers, the body (read whole: Node's fetch refuses a
 * streamed request body without `duplex`, which is how miniflare hands the Worker's request over), its redirect
 * mode, and the answer as the server sent it.
 *
 * @param {Request} request
 * @returns {Promise<Response>}
 */
async function forward(request) {
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  return fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: hasBody ? await request.arrayBuffer() : undefined,
    redirect: request.redirect,
    signal: request.signal,
  });
}

/**
 * miniflare's `outboundService` for a workerd pool's Worker: a loopback fetch goes through; anything else gets a 502
 * whose body names the guard (never mistaken for an answer), and is kept for NETWORK_TEARDOWN, which fails the run.
 *
 * @param {Request} request
 * @returns {Promise<Response>}
 */
export async function refuseOutbound(request) {
  const url = new URL(request.url);
  if (isLoopback(url.hostname)) return forward(request);
  const message = refusal(`${request.method} ${url.origin}${url.pathname}`, url.hostname).message;
  return new Response(message, { status: 502, headers: { 'content-type': 'text/plain', 'x-hana-test-network': 'refused' } });
}

/**
 * An `outboundService` that answers the listed URLs itself (a key with a query matches that whole URL; one without,
 * the origin and path with any query) and refuses the rest as
 * refuseOutbound does: for a Worker whose code reads a fixed outside URL that the test can't stub from its own isolate
 * (another Worker of the config). Each answer is the test's deliberate stand-in, never a recording of the real host.
 *
 * @param {Record<string, (request: Request) => Response | Promise<Response>>} answers
 * @returns {(request: Request) => Promise<Response>}
 */
export function answerOutbound(answers) {
  return async (request) => {
    const url = new URL(request.url);
    // The whole URL first (a listed query must match exactly), then the origin and path (any query).
    const answer = answers[url.href] ?? answers[`${url.origin}${url.pathname}`];
    return answer ? answer(request) : refuseOutbound(request);
  };
}

/**
 * A connect call's host (`net.connect`, `tls.connect`, `Socket#connect`): from the options object, or the port's
 * companion argument. Null for a local socket path (IPC: never a network).
 *
 * @param {unknown[]} args
 * @returns {string | null}
 */
export function connectHost(args) {
  let a = args[0];
  if (Array.isArray(a)) a = a[0]; // the internal normalised form
  if (a !== null && typeof a === 'object') {
    const o = /** @type {any} */ (a);
    return o.path !== undefined ? null : (o.host ?? o.hostname ?? 'localhost');
  }
  if (typeof a === 'string' && !/^\d+$/u.test(a)) return null; // a socket path
  return typeof args[1] === 'string' ? args[1] : 'localhost';
}

/**
 * An http(s) request's host: from a URL or string (an options object after it may name another host), else from the
 * options (`hostname`, then `host`, its port dropped). Null for a socket path.
 *
 * @param {unknown[]} args
 * @returns {string | null}
 */
export function requestHost(args) {
  const a = args[0];
  const fromOptions = (o) => {
    if (o.socketPath !== undefined) return null;
    const h = String(o.hostname ?? o.host ?? 'localhost');
    return h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.replace(/:\d+$/u, '');
  };
  if (typeof a === 'string' || a instanceof URL) {
    const o = /** @type {any} */ (args[1]);
    if (o !== null && typeof o === 'object' && (o.hostname !== undefined || o.host !== undefined || o.socketPath !== undefined)) return fromOptions(o);
    try {
      return new URL(a).hostname;
    } catch {
      return 'localhost'; // not a URL: a path on localhost
    }
  }
  if (a !== null && typeof a === 'object') return fromOptions(a);
  return 'localhost';
}

/**
 * A dgram send's or connect's address: the first string from `from` on (send: after the message; connect: after the
 * port). Null when there is none (a connected socket's send: its connect was checked).
 *
 * @param {unknown[]} args
 * @param {number} from
 * @returns {string | null}
 */
export function datagramHost(args, from) {
  for (let i = from; i < args.length; i++) if (typeof args[i] === 'string') return /** @type {string} */ (args[i]);
  return null;
}
