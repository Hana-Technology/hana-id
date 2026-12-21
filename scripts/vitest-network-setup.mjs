// The Node pools' network guard (NETWORK_GUARD in scripts/vitest-network.mjs, which says what and why): a vitest
// `setupFiles` entry. Installs the refusals in this worker once, then fails each test during which anything was
// refused, even if the code under test caught the error.
import dgram from 'node:dgram';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';
import { afterAll, afterEach } from 'vitest';
import { NETWORK_ALLOWED, connectHost, currentTestFile, datagramHost, isInvalidName, isLoopback, refusal, refusals, requestHost } from './vitest-network.mjs';

/** Whether the file running now may reach a live host (NETWORK_ALLOWED). */
const allowed = () => {
  const file = currentTestFile();
  return file !== null && Object.hasOwn(NETWORK_ALLOWED, file);
};
/** Whether a call to `host` is refused (null: a local socket, never a network). */
const refused = (host) => host !== null && !isLoopback(host) && (isInvalidName(host) || !allowed());

export function installNetworkGuard() {
  const g = /** @type {any} */ (globalThis);
  if (g.__hanaNetworkGuard) return;
  g.__hanaNetworkGuard = true;

  const realFetch = globalThis.fetch;
  if (typeof realFetch === 'function') {
    globalThis.fetch = function guardedFetch(input, init) {
      let host = null;
      let what = 'fetch';
      try {
        const u = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
        if (/^(https?|wss?):$/u.test(u.protocol)) {
          host = u.hostname;
          what = `fetch ${u.origin}${u.pathname}`;
        }
      } catch {
        // not a URL fetch can send: fetch itself rejects it
      }
      if (refused(host)) return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: refusal(what, host) }));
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

  // DNS: a name lookup, a reverse lookup or any resolve is a packet to a resolver. An IP literal is no query.
  const queried = (name) => typeof name === 'string' && net.isIP(name) === 0 && refused(name);
  const wrapCallback = (target, name, label) => {
    const real = target[name];
    if (typeof real !== 'function') return;
    target[name] = function guardedDns(host, ...rest) {
      if (queried(host)) {
        const callback = rest.at(-1);
        const e = refusal(label, host);
        if (typeof callback === 'function') return void process.nextTick(() => callback(e));
        throw e;
      }
      return real.call(this, host, ...rest);
    };
  };
  const wrapPromise = (target, name, label) => {
    const real = target[name];
    if (typeof real !== 'function') return;
    target[name] = function guardedDnsPromise(host, ...rest) {
      if (queried(host)) return Promise.reject(refusal(label, host));
      return real.call(this, host, ...rest);
    };
  };
  const RESOLVES = Object.keys(dns).filter((k) => /^resolve/u.test(k) && typeof dns[k] === 'function');
  wrapCallback(dns, 'lookup', 'a DNS lookup');
  wrapPromise(dns.promises, 'lookup', 'a DNS lookup');
  for (const r of RESOLVES) {
    wrapCallback(dns, r, `dns.${r}`);
    wrapCallback(dns.Resolver.prototype, r, `dns.Resolver#${r}`);
    wrapPromise(dns.promises, r, `dns.promises.${r}`);
    wrapPromise(dns.promises.Resolver.prototype, r, `dns.promises.Resolver#${r}`);
  }
  // reverse(ip): a PTR query for a non-loopback address (an IP, so the name rule above doesn't apply).
  const wrapReverse = (target, label, promise) => {
    const real = target.reverse;
    if (typeof real !== 'function') return;
    target.reverse = function guardedReverse(ip, ...rest) {
      if (refused(ip)) {
        const e = refusal(label, ip);
        if (promise) return Promise.reject(e);
        const callback = rest.at(-1);
        if (typeof callback === 'function') return void process.nextTick(() => callback(e));
        throw e;
      }
      return real.call(this, ip, ...rest);
    };
  };
  wrapReverse(dns, 'dns.reverse', false);
  wrapReverse(dns.Resolver.prototype, 'dns.Resolver#reverse', false);
  wrapReverse(dns.promises, 'dns.promises.reverse', true);
  wrapReverse(dns.promises.Resolver.prototype, 'dns.promises.Resolver#reverse', true);
  // lookupService(address, port): a reverse query for a non-loopback address.
  const lookupService = dns.lookupService;
  dns.lookupService = function guardedLookupService(address, ...rest) {
    if (refused(address)) throw refusal('dns.lookupService', address);
    return lookupService.call(this, address, ...rest);
  };
  const lookupServicePromise = dns.promises.lookupService;
  dns.promises.lookupService = function guardedLookupServicePromise(address, ...rest) {
    if (refused(address)) return Promise.reject(refusal('dns.lookupService', address));
    return lookupServicePromise.call(this, address, ...rest);
  };

  // UDP: a datagram to a non-loopback address (send's address argument, or connect's).
  const send = dgram.Socket.prototype.send;
  dgram.Socket.prototype.send = function guardedSend(...args) {
    const host = datagramHost(args, 1);
    if (refused(host)) throw refusal('a UDP datagram', host);
    return send.apply(this, args);
  };
  const udpConnect = dgram.Socket.prototype.connect;
  dgram.Socket.prototype.connect = function guardedUdpConnect(...args) {
    const host = datagramHost(args, 1);
    if (refused(host)) throw refusal('a UDP connection', host);
    return udpConnect.apply(this, args);
  };

  // `import { request } from 'node:https'` and the like read the patched functions too.
  syncBuiltinESMExports();
}

installNetworkGuard();

/** Fails the test (or the file's hooks) when anything was refused since the last check, caught or not. */
function failOnRefusals(when) {
  const list = refusals();
  if (list.length === 0) return;
  const seen = list.splice(0, list.length);
  throw new Error(`no live network in tests (scripts/vitest-network.mjs): ${when} reached ${seen.length} live host call(s), refused: ${seen.map((r) => `${r.what} (${r.host})`).join('; ')}. Answer each with a fake or a recording.`);
}
afterEach(() => failOnRefusals('this test'));
afterAll(() => failOnRefusals("this file's hooks or module"));
