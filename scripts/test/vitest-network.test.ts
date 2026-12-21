// scripts/vitest-network.mjs: the loopback rule, the host each Node API names, the workerd outbound service, and the
// Node guard itself (this suite runs under it: scripts/vitest.config.ts). Nothing here leaves the machine: every
// refused call is refused before a DNS query or a connection, and each test empties the refusals it made on purpose,
// so the guard's afterEach doesn't fail it.
import { execFile } from 'node:child_process';
import dgram from 'node:dgram';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import teardown from '../vitest-network-teardown.mjs';
import { answerOutbound, connectHost, datagramHost, isInvalidName, isLoopback, refusals, refuseOutbound, requestHost } from '../vitest-network.mjs';

/** The refusals made on purpose by the test, taken off the list (so the guard's afterEach sees none). */
const taken = () => refusals().splice(0).map((r) => `${r.what} ${r.host}`);
afterEach(() => void taken());

describe('isLoopback', () => {
  it('takes this machine in every spelling', () => {
    for (const h of [undefined, null, '', 'localhost', 'LOCALHOST', 'localhost.', '127.0.0.1', '127.1.2.3', '127.255.255.255', '0.0.0.0', '::1', '[::1]', '0::1', '0:0:0:0:0:0:0:1', '[0::1]', '::', '::ffff:127.0.0.1', '[::ffff:7f00:1]', '::ffff:7f12:3456']) {
      expect(isLoopback(h), String(h)).toBe(true);
    }
  });

  it('refuses everything else: other addresses, invalid ones, and any name but localhost', () => {
    for (const h of ['127.999.1.1', '128.0.0.1', '10.0.0.1', '192.168.1.1', '::2', '::ffff:10.0.0.1', '[::ffff:a00:1]', 'app.localhost', 'localhost.example', 'example.com', 'near-testnet.drpc.org', 'rpc.test.invalid', '127.0.0.1.nip.io']) {
      expect(isLoopback(h), h).toBe(false);
    }
  });

  it('.invalid names (RFC 6761) are refused but not leaks', () => {
    expect(isInvalidName('rpc.test.invalid')).toBe(true);
    expect(isInvalidName('RPC.TEST.INVALID.')).toBe(true);
    expect(isInvalidName('invalid')).toBe(true);
    expect(isInvalidName('invalid.example')).toBe(false);
    expect(isInvalidName(null)).toBe(false);
  });
});

describe('the host each Node API names', () => {
  it('connectHost: the options object, the port and host pair, an IPC path, the internal array form', () => {
    expect(connectHost([{ host: 'example.com', port: 443 }])).toBe('example.com');
    expect(connectHost([{ hostname: 'example.com', port: 443 }])).toBe('example.com');
    expect(connectHost([{ port: 443 }])).toBe('localhost');
    expect(connectHost([{ path: '/tmp/sock' }])).toBeNull();
    expect(connectHost([443, 'example.com'])).toBe('example.com');
    expect(connectHost(['443', 'example.com'])).toBe('example.com');
    expect(connectHost([443])).toBe('localhost');
    expect(connectHost(['/tmp/sock'])).toBeNull();
    expect(connectHost([[{ host: 'example.com', port: 1 }, null]])).toBe('example.com');
  });

  it('requestHost: a URL or string, options after it, options alone, a socket path', () => {
    expect(requestHost(['https://example.com/x'])).toBe('example.com');
    expect(requestHost([new URL('http://127.0.0.1:8080/')])).toBe('127.0.0.1');
    expect(requestHost(['http://127.0.0.1/', { hostname: 'example.com' }])).toBe('example.com');
    expect(requestHost(['http://example.com/', () => undefined])).toBe('example.com');
    expect(requestHost([{ host: 'example.com:8443' }])).toBe('example.com');
    expect(requestHost([{ hostname: 'example.com', host: 'other.example' }])).toBe('example.com');
    expect(requestHost([{ host: '[::1]:80' }])).toBe('[::1]');
    expect(requestHost([{ socketPath: '/tmp/sock' }])).toBeNull();
    expect(requestHost([{}])).toBe('localhost');
    expect(requestHost(['not a url'])).toBe('localhost');
  });

  it('datagramHost: the first string after the message or port', () => {
    expect(datagramHost([Buffer.from('x'), 53, '8.8.8.8'], 1)).toBe('8.8.8.8');
    expect(datagramHost([Buffer.from('x'), 0, 1, 53, '8.8.8.8', () => undefined], 1)).toBe('8.8.8.8');
    expect(datagramHost([Buffer.from('x')], 1)).toBeNull();
    expect(datagramHost([53, '1.1.1.1'], 1)).toBe('1.1.1.1');
  });
});

describe('refuseOutbound (workerd)', () => {
  it('answers a live host with a 502 that names the guard, keeping the origin and path but never the query', async () => {
    const r = await refuseOutbound(new Request('https://www.googleapis.com/oauth2/v3/certs?token=secret'));
    expect(r.status).toBe(502);
    expect(r.headers.get('x-hana-test-network')).toBe('refused');
    expect(await r.text()).toContain('no live network in tests');
    expect(taken()).toEqual(['GET https://www.googleapis.com/oauth2/v3/certs www.googleapis.com']);
  });

  it('refuses .invalid without counting it', async () => {
    expect((await refuseOutbound(new Request('https://rpc.test.invalid/', { method: 'POST', body: '{}' }))).status).toBe(502);
    expect(taken()).toEqual([]);
  });

  it('passes a loopback POST on intact: method, headers, a streamed body, the status and body of the answer, a redirect as the request asked', async () => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        if (req.url === '/moved') return void res.writeHead(307, { location: '/elsewhere' }).end();
        res.writeHead(201, { 'content-type': 'application/json', 'x-echo': String(req.headers['x-test']) }).end(JSON.stringify({ method: req.method, body }));
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    try {
      const { port } = server.address() as net.AddressInfo;
      // As miniflare hands a Worker's request over: the body a stream.
      const stream = new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0","id":1}')), c.close()) });
      const r = await refuseOutbound(new Request(`http://127.0.0.1:${port}/rpc`, { method: 'POST', headers: { 'x-test': 'yes' }, body: stream, duplex: 'half' } as RequestInit));
      expect([r.status, r.headers.get('x-echo')]).toEqual([201, 'yes']);
      expect(await r.json()).toEqual({ method: 'POST', body: '{"jsonrpc":"2.0","id":1}' });
      const moved = await refuseOutbound(new Request(`http://127.0.0.1:${port}/moved`, { redirect: 'manual' }));
      expect([moved.status, moved.headers.get('location')]).toEqual([307, '/elsewhere']);
      expect(taken()).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('lets a loopback fetch through', async () => {
    const server = http.createServer((_req, res) => res.end('local'));
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    try {
      const { port } = server.address() as net.AddressInfo;
      const r = await refuseOutbound(new Request(`http://127.0.0.1:${port}/x`));
      expect(await r.text()).toBe('local');
      expect(taken()).toEqual([]);
    } finally {
      server.close();
    }
  });
});

describe('answerOutbound (workerd)', () => {
  it('answers the listed URL itself, whatever the query, and refuses the rest', async () => {
    const out = answerOutbound({ 'https://www.googleapis.com/oauth2/v3/certs': () => new Response('down', { status: 503 }) });
    expect((await out(new Request('https://www.googleapis.com/oauth2/v3/certs?x=1'))).status).toBe(503);
    expect(taken()).toEqual([]);
    expect((await out(new Request('https://www.googleapis.com/other'))).status).toBe(502);
    expect(taken()).toEqual(['GET https://www.googleapis.com/other www.googleapis.com']);
    const exact = answerOutbound({ 'https://a.example/x?k=1': () => new Response('one') });
    expect(await (await exact(new Request('https://a.example/x?k=1'))).text()).toBe('one');
    expect((await exact(new Request('https://a.example/x?k=2'))).status).toBe(502);
    expect(taken()).toEqual(['GET https://a.example/x a.example']);
  });
});

describe('the Node guard (installed in this worker by setupFiles)', () => {
  it('refuses fetch, net, tls, http(s), dns and dgram to a live host, before any connection or query', async () => {
    await expect(fetch('https://example.com/a?q=1')).rejects.toThrow('fetch failed');
    expect(() => net.connect(443, 'example.com')).toThrow(/refused/u);
    expect(() => tls.connect({ host: 'example.com', port: 443 })).toThrow(/refused/u);
    expect(() => http.get('http://example.com/')).toThrow(/refused/u);
    expect(() => https.request({ hostname: 'example.com' })).toThrow(/refused/u);
    const socket = new net.Socket();
    const failed = new Promise<Error>((ok) => socket.once('error', ok));
    socket.connect(443, '93.184.215.14');
    expect((await failed).message).toMatch(/refused/u);
    await expect(dns.promises.lookup('example.com')).rejects.toThrow(/refused/u);
    await expect(dns.promises.resolve4('example.com')).rejects.toThrow(/refused/u);
    await expect(new dns.promises.Resolver().resolveTxt('example.com')).rejects.toThrow(/refused/u);
    await expect(new Promise((ok, no) => dns.resolveMx('example.com', (e, v) => (e ? no(e) : ok(v))))).rejects.toThrow(/refused/u);
    await expect(new Promise((ok, no) => new dns.Resolver().resolve('example.com', (e, v) => (e ? no(e) : ok(v))))).rejects.toThrow(/refused/u);
    expect(() => dns.lookupService('8.8.8.8', 53, () => undefined)).toThrow(/refused/u);
    await expect(dns.promises.reverse('8.8.8.8')).rejects.toThrow(/refused/u);
    await expect(new Promise((ok, no) => new dns.Resolver().reverse('1.1.1.1', (e, v) => (e ? no(e) : ok(v))))).rejects.toThrow(/refused/u);
    const udp = dgram.createSocket('udp4');
    try {
      expect(() => udp.send(Buffer.from('x'), 53, '8.8.8.8')).toThrow(/refused/u);
      expect(() => udp.connect(53, '8.8.8.8')).toThrow(/refused/u);
    } finally {
      udp.close();
    }
    expect(taken()).toEqual([
      'fetch https://example.com/a example.com',
      'a connection example.com',
      'a TLS connection example.com',
      'http.get example.com',
      'https.request example.com',
      'a connection 93.184.215.14',
      'a DNS lookup example.com',
      'dns.promises.resolve4 example.com',
      'dns.promises.Resolver#resolveTxt example.com',
      'dns.resolveMx example.com',
      'dns.Resolver#resolve example.com',
      'dns.lookupService 8.8.8.8',
      'dns.promises.reverse 8.8.8.8',
      'dns.Resolver#reverse 1.1.1.1',
      'a UDP datagram 8.8.8.8',
      'a UDP connection 8.8.8.8',
    ]);
  });

  it('lets the loopback through', async () => {
    const server = http.createServer((_req, res) => res.end('ok'));
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    try {
      const { port } = server.address() as net.AddressInfo;
      expect(await (await fetch(`http://localhost:${port}/`)).text()).toBe('ok');
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('ok');
      expect((await dns.promises.lookup('localhost')).address).toMatch(/^(127\.|::1)/u);
      expect(taken()).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('keeps a refusal the code under test caught, for the afterEach that fails the test', async () => {
    await fetch('https://example.com/').catch(() => 'swallowed');
    expect(refusals().map((r) => r.host)).toEqual(['example.com']);
    expect(refusals()[0]!.file).toBe('scripts/test/vitest-network.test.ts');
    taken();
  });
});

describe('a refusal fails the test or the run, even when it was caught', () => {
  it('Node: the guard\'s afterEach fails a test that swallowed a refused fetch', async () => {
    const root = fileURLToPath(new URL('./fixtures/network-guard/', import.meta.url));
    const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
    const run = await promisify(execFile)(process.execPath, [vitest, 'run', '--root', root], { env: { ...process.env, HANA_TEST_RETRY: '' } }).then(
      (r) => ({ code: 0, out: r.stdout + r.stderr }),
      (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, out: e.stdout + e.stderr }),
    );
    expect(run.code).toBe(1);
    expect(run.out).toContain('this test reached 1 live host call(s), refused: fetch https://example.com/ (example.com)');
  }, 60_000);

  it('workerd: the teardown sets exit code 1 when refuseOutbound refused anything, and leaves it alone otherwise', async () => {
    const before = process.exitCode;
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      (teardown() as () => void)();
      expect(process.exitCode).toBe(before);
      const end = teardown() as () => void;
      await refuseOutbound(new Request('https://www.googleapis.com/oauth2/v3/certs'));
      end();
      expect(process.exitCode).toBe(1);
      expect(quiet.mock.calls.flat().join('\n')).toContain('1× GET https://www.googleapis.com/oauth2/v3/certs');
      expect(refusals()).toEqual([]);
    } finally {
      process.exitCode = before;
      quiet.mockRestore();
    }
  });
});
