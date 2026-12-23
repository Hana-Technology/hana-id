// The outside service check: what it reads, that a problem is retried and then fails the run, and that nothing from the
// secret targets is ever printed. Stubbed fetch: no network.
import { loadEnv } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { ATTEMPTS, SDK_PACKAGES, TARGETS_ENV, parseTargets, serviceCheck } from '../lib/service-check.ts';

const m = loadEnv('sandbox-dev');
const KEY = 'pk_test_secretkey';
const ORIGIN = 'https://partner-site.example';
const PAGE = 'https://hidden-demo.example';
const targets = JSON.stringify({ apps: [{ key: KEY, origins: [ORIGIN] }], pages: [PAGE] });

/** Every service answering well, except what `over` answers (undefined: as usual). */
function world(over: (url: string, init: RequestInit) => Response | Error | undefined = () => undefined) {
  const seen: { url: string; init: RequestInit }[] = [];
  const lines: string[] = [];
  let slept = 0;
  const fetchFn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    seen.push({ url, init });
    const o = over(url, init);
    if (o instanceof Error) throw o;
    if (o) return o;
    if (url === `${m.apiUrl}/v1/health`) return Response.json({ ok: true, env: m.name });
    if (url === `${m.apiUrl}/v1/app`) return Response.json({ loginMethods: ['email'] });
    if (url.endsWith('/jwks.json')) return Response.json({ keys: [{ kid: 'a' }] });
    if (url === m.rpc) return Response.json({ result: { amount: `18${'0'.repeat(24)}` } });
    if (url.startsWith('https://registry.npmjs.org/')) return Response.json({ version: '1.2.3' });
    return new Response('<!doctype html>');
  }) as typeof fetch;
  const run = (env: Record<string, string | undefined> = { [TARGETS_ENV]: targets }) =>
    serviceCheck(['sandbox-dev'], { log: (l) => lines.push(l), env, fetch: fetchFn, sleep: async () => void slept++ });
  return { run, seen, lines, slept: () => slept };
}

describe('service-check', () => {
  it('passes when everything answers, having read every service, page, balance and package once', async () => {
    const w = world();
    expect(await w.run()).toBe(0);
    const urls = w.seen.map((s) => s.url);
    for (const u of [
      `${m.apiUrl}/v1/health`, `${m.apiUrl}/v1/app`, `${m.identityToken!.iss}/jwks.json`, `${m.emailIssuer!.iss}/jwks.json`,
      ...['/login', '/login/email', '/approve', '/home'].map((p) => `${m.authOrigin}${p}`),
      `${m.vaultOrigin}/vault?pk=${KEY}`, PAGE, ...SDK_PACKAGES.map((p) => `https://registry.npmjs.org/${p}/latest`),
    ]) expect(urls.filter((x) => x === u), u).toHaveLength(1);
    const accounts = w.seen.filter((s) => s.url === m.rpc).map((s) => JSON.parse(String(s.init.body)).params.account_id);
    expect(accounts.sort()).toEqual([m.relayer, m.near!.relay!.account].sort());
    expect(new Headers(w.seen.find((s) => s.url.endsWith('/v1/app'))!.init.headers).get('origin')).toBe(ORIGIN);
    expect(w.slept()).toBe(0);
  });

  it('only reads: GET everywhere, and a view query to the RPC', async () => {
    const w = world();
    await w.run();
    for (const s of w.seen) {
      // Every request gives up by itself, so a stalled server can't hold the run.
      expect(s.init.signal, s.url).toBeInstanceOf(AbortSignal);
      if (s.url === m.rpc) {
        expect(JSON.parse(String(s.init.body)).method).toBe('query');
        continue;
      }
      expect(s.init.method ?? 'GET', s.url).toBe('GET');
      // A page that redirects to any working page is not a working page.
      expect(s.init.redirect, s.url).toBe('manual');
    }
  });

  it('tries again before it reports, so one dropped request is not a problem', async () => {
    let failures = 0;
    const w = world((url) => (url === PAGE && failures++ === 0 ? new Response('', { status: 503 }) : undefined));
    expect(await w.run()).toBe(0);
    expect(w.slept()).toBe(1);
  });

  it.each<[string, (url: string) => Response | Error | undefined, string]>([
    ['the API is down', (u) => (u.endsWith('/v1/health') ? new Response('', { status: 500 }) : undefined), 'PROBLEM  API: HTTP 500'],
    ['the API says it is another env', (u) => (u.endsWith('/v1/health') ? Response.json({ ok: true, env: 'x' }) : undefined), 'PROBLEM  API: health is not ok'],
    ['the app refuses its address', (u) => (u.endsWith('/v1/app') ? Response.json({}, { status: 403 }) : undefined), 'PROBLEM  app 1, address 1: HTTP 403'],
    ['the app has no sign-in method', (u) => (u.endsWith('/v1/app') ? Response.json({ loginMethods: [] }) : undefined), 'PROBLEM  app 1, address 1: no sign-in method is on'],
    ['no email keys are published', (u) => (u === `${m.emailIssuer!.iss}/jwks.json` ? Response.json({ keys: [] }) : undefined), 'PROBLEM  email sign-in keys: no keys are published'],
    ['a page redirects', (u) => (u.endsWith('/home') ? new Response(null, { status: 302 }) : undefined), 'PROBLEM  Passport Home: HTTP 302'],
    ['a page is empty', (u) => (u.endsWith('/approve') ? new Response(' ') : undefined), 'PROBLEM  approval page: the page is empty'],
    ['a package is deprecated', (u) => (u.includes('npmjs') && u.includes('/web/') ? Response.json({ version: '1.0.0', deprecated: 'old' }) : undefined), 'PROBLEM  @hana-id/web on npm: the latest version is marked deprecated'],
    ['an account runs low', (u) => (u === m.rpc ? Response.json({ result: { amount: `4${'9'.repeat(24)}` } }) : undefined), `PROBLEM  balance of ${m.relayer}: 4.99 NEAR left, want 5 or more`],
    ['no RPC answers', (u) => (u === m.rpc || u === m.rpcFallback ? new TypeError('x') : undefined), `PROBLEM  balance of ${m.relayer}: no RPC answered`],
  ])('fails when %s', async (_name, over, line) => {
    const w = world(over);
    expect(await w.run()).toBe(1);
    expect(w.lines).toContain(line);
    expect(w.slept()).toBeGreaterThanOrEqual(ATTEMPTS - 1);
  });

  it('reports an answer that stalls half way as no answer, not as bad JSON', async () => {
    const stalled = () => Object.assign(new Response('{}'), { json: () => Promise.reject(new DOMException('x', 'TimeoutError')) });
    const w = world((u) => (u.endsWith('/v1/health') ? stalled() : undefined));
    expect(await w.run()).toBe(1);
    expect(w.lines).toContain('PROBLEM  API: no answer in 15 s');
  });

  it('asks the second RPC when the first does not answer', async () => {
    const w = world((u) => (u === m.rpc ? new TypeError('x') : u === m.rpcFallback ? Response.json({ result: { amount: `9${'0'.repeat(24)}` } }) : undefined));
    expect(await w.run()).toBe(0);
  });

  it('never prints a value from the targets, whatever fails (the logs are public)', async () => {
    const w = world((u) => (u === PAGE || u.includes(KEY) || u.endsWith('/v1/app') ? new TypeError(`fetch failed ${PAGE} ${KEY} ${ORIGIN}`) : undefined));
    expect(await w.run()).toBe(1);
    const out = w.lines.join('\n');
    expect(out).toContain('PROBLEM  page 1: could not connect');
    for (const v of [KEY, ORIGIN, PAGE, 'partner-site', 'hidden-demo']) expect(out).not.toContain(v);
  });

  it('refuses missing or malformed targets without showing them', async () => {
    await expect(world().run({})).rejects.toThrow(`${TARGETS_ENV} is not set`);
    for (const bad of [`{${KEY}`, '{}', 'null', JSON.stringify({ apps: [], pages: [] }), JSON.stringify({ apps: [{ key: KEY, origins: [] }], pages: [] }), JSON.stringify({ apps: [{ key: KEY, origins: [ORIGIN] }], pages: ['http://x.example'] })]) {
      let said = '';
      try { parseTargets(bad); } catch (e) { said = (e as Error).message; }
      expect(said, bad).toMatch(/is not JSON|wrong shape/u);
      expect(said).not.toContain(KEY);
    }
  });
});
