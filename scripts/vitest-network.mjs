// No live network in the unit tests (docs/testing.md "No live network"). Tests answer every outside call from a fake
// or a recording; a test that reaches a real host by mistake spends a public provider's per-IP allowance (dRPC's free
// tier rate-limited the office IP on 2026-12-21, during runs on two machines) and depends on that host being up.
//
// Two guards, one per kind of pool:
//   - Node pools: this file is a vitest `setupFiles` entry (NETWORK_GUARD). In each test worker it makes `fetch`,
//     `net` / `tls` connections, `http(s).request` / `get` and `dns.lookup` refuse every host but the loopback, with an
//     error that names the host. Child processes a test starts are not covered (they get their own Node).
//   - workerd pools (@cloudflare/vitest-plugin): the Worker's fetches never pass through Node's modules, so each Worker
//     gets `outboundService: refuseOutbound` in its miniflare options: every fetch that leaves the Worker (one no test
//     stubbed) ends there and is refused. Service bindings and Durable Objects are not outbound and still work.
//
// The opt-out: a test file that genuinely needs a network goes in NETWORK_ALLOWED (its path from the repo root), with
// the reason beside it. None does today: the probes that read real chains are scripts a person runs, not tests.
//
// No dependencies beyond Node's standard library, as scripts/vitest-retry.mjs. A change here runs every package in
// verify (VERIFY_FILES).
import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { dirname, relative, resolve } from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** This file's path, for a config's `setupFiles` (first, so it is in place before any other setup file runs). */
export const NETWORK_GUARD = fileURLToPath(import.meta.url);

/** Test files (from the repo root) that may reach a live host, each with its reason. Empty: none needs one. */
export const NETWORK_ALLOWED = Object.freeze(/** @type {Record<string, string>} */ ({}));

/** Whether `host` is this machine: localhost (and `*.localhost`), 127.0.0.0/8, ::1, or the unspecified address. */
export function isLoopback(host) {
  if (host === undefined || host === null) return true; // Node's own default for a missing host is localhost
  let h = String(host).toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h === '' || h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '::' || h === '0.0.0.0' || h === '0:0:0:0:0:0:0:1') return true;
  if (h.startsWith('::ffff:')) h = h.slice(7);
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(h);
}

/** HANA_TEST_NETWORK_LOG=<path>: each refusal is also written there, one JSON line (host, what, test file, pid). */
function record(what, host) {
  const path = process.env.HANA_TEST_NETWORK_LOG;
  if (!path) return;
  try {
    appendFileSync(path, `${JSON.stringify({ host, what, file: currentTestFile(), pid: process.pid, stack: new Error().stack?.split('\n').slice(3, 9).map((l) => l.trim()) })}\n`);
  } catch {
    // a log that can't be written never changes the refusal
  }
}

/** The error a refused call gets: it names the host, so the test that leaked is plain from its failure. */
export function refusal(what, host) {
  record(what, host);
  const e = new Error(`no live network in tests (scripts/vitest-network.mjs): ${what} to ${host} refused; answer it with a fake or a recording, or list the test in NETWORK_ALLOWED with the reason`);
  /** @type {any} */ (e).code = 'ECONNREFUSED';
  return e;
}

/**
 * miniflare's `outboundService` for a workerd pool's Worker: refuses whatever leaves the Worker, except the loopback.
 * The Worker's `fetch` then fails as a network failure would (a 502 from the refusal is never mistaken for an answer:
 * its body names the guard).
 *
 * @param {Request} request
 * @returns {Promise<Response>}
 */
export async function refuseOutbound(request) {
  const url = new URL(request.url);
  if (isLoopback(url.hostname)) return fetch(request);
  // The origin and path only: a query can carry a test token, and no token is ever written out.
  const message = refusal(`${request.method} ${url.origin}${url.pathname}`, url.hostname).message;
  console.error(message);
  return new Response(message, { status: 502, headers: { 'content-type': 'text/plain', 'x-hana-test-network': 'refused' } });
}

/** The test file vitest is running in this worker, from the repo root (null outside a vitest worker). */
function currentTestFile() {
  const file = /** @type {any} */ (globalThis).__vitest_worker__?.filepath ?? /** @type {any} */ (globalThis).__vitest_worker__?.current?.file?.filepath;
  return typeof file === 'string' ? relative(REPO, file) : null;
}

/** Whether the test running now may reach a live host (NETWORK_ALLOWED). */
const allowed = () => {
  const file = currentTestFile();
  return file !== null && Object.hasOwn(NETWORK_ALLOWED, file);
};

/** A connect call's host, or null for a local socket path (IPC: never a network). */
function connectHost(args) {
  let a = args[0];
  if (Array.isArray(a)) a = a[0];
  if (a !== null && typeof a === 'object') return a.path !== undefined ? null : (a.host ?? a.hostname ?? 'localhost');
  if (typeof a === 'string' && !/^\d+$/u.test(a)) return null; // a socket path
  return typeof args[1] === 'string' ? args[1] : 'localhost';
}

/** An http(s) request's host: from a URL or string, else from the options. Null for a socket path. */
function requestHost(args) {
  const a = args[0];
  if (typeof a === 'string' || a instanceof URL) {
    try {
      return new URL(a).hostname;
    } catch {
      return 'localhost';
    }
  }
  if (a !== null && typeof a === 'object') {
    if (a.socketPath !== undefined) return null;
    return String(a.hostname ?? a.host ?? 'localhost').replace(/:\d+$/u, '');
  }
  return 'localhost';
}

/** Installs the Node guard in this process (once). */
export function installNetworkGuard() {
  const g = /** @type {any} */ (globalThis);
  if (g.__hanaNetworkGuard) return;
  g.__hanaNetworkGuard = true;
  const refused = (host) => host !== null && !isLoopback(host) && !allowed();

  const realFetch = globalThis.fetch;
  if (typeof realFetch === 'function') {
    globalThis.fetch = function guardedFetch(input, init) {
      let host = null;
      try {
        const u = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
        if (/^(https?|wss?):$/u.test(u.protocol)) host = u.hostname;
      } catch {
        // not a URL fetch can send: fetch itself rejects it
      }
      if (refused(host)) return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: refusal('fetch', host) }));
      return realFetch.call(this, input, init);
    };
  }

  const socketConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(...args) {
    const host = connectHost(args);
    if (refused(host)) {
      const e = refusal('a connection', host);
      process.nextTick(() => this.destroy(e));
      return this;
    }
    return socketConnect.apply(this, args);
  };
  for (const name of /** @type {const} */ (['connect', 'createConnection'])) {
    const real = net[name];
    net[name] = function guardedNet(...args) {
      const host = connectHost(args);
      if (refused(host)) throw refusal('a connection', host);
      return real.apply(this, args);
    };
  }
  const tlsConnect = tls.connect;
  tls.connect = function guardedTls(...args) {
    const host = connectHost(args);
    if (refused(host)) throw refusal('a TLS connection', host);
    return tlsConnect.apply(this, args);
  };
  for (const [label, mod] of /** @type {const} */ ([['http', http], ['https', https]])) {
    for (const name of /** @type {const} */ (['request', 'get'])) {
      const real = mod[name];
      mod[name] = function guardedRequest(...args) {
        const host = requestHost(args);
        if (refused(host)) throw refusal(`${label}.${name}`, host);
        return real.apply(this, args);
      };
    }
  }
  const lookup = dns.lookup;
  dns.lookup = function guardedLookup(host, ...rest) {
    if (refused(host) && net.isIP(host) === 0) {
      const callback = rest.at(-1);
      const e = refusal('a DNS lookup', host);
      if (typeof callback === 'function') return void process.nextTick(() => callback(e));
      throw e;
    }
    return lookup.call(this, host, ...rest);
  };
  const lookupPromise = dns.promises.lookup;
  dns.promises.lookup = function guardedLookupPromise(host, ...rest) {
    if (refused(host) && net.isIP(host) === 0) return Promise.reject(refusal('a DNS lookup', host));
    return lookupPromise.call(this, host, ...rest);
  };
  // `import { request } from 'node:https'` and the like read the patched functions too.
  syncBuiltinESMExports();
}

// As a setup file (or `node --import`), the guard is installed on load. A vitest config only imports NETWORK_GUARD and
// refuseOutbound from here: the config process itself (vite, miniflare) is left alone.
if (/** @type {any} */ (globalThis).__vitest_worker__ !== undefined || process.env.HANA_NETWORK_GUARD_PRELOAD === '1') installNetworkGuard();
