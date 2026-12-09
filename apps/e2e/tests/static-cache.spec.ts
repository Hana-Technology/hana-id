// D994 (cut 8), on the stack's auth and vault origins, served by apps/api's own page hosts over this checkout's build:
// the content-hashed scripts, stylesheet and fonts of the sign-in pages may be kept by a browser for a year (so a
// later window asks for none of them again), while every page, the rules file and `vault.js` are still asked for on
// every load, so a deploy still reaches every browser at its next page load. The callback page's preconnect hints
// raise no policy violation.
import { test as base, expect } from '@playwright/test';
import { AUTH_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const head = async (url: string): Promise<{ status: number; headers: Headers; text: string }> => {
  const res = await fetch(url, { redirect: 'manual' });
  return { status: res.status, headers: res.headers, text: await res.text() };
};
/** The same-origin files a page's HTML names: its stylesheet, its module and the module's chunks. */
const named = (html: string): string[] => [...html.matchAll(/<(?:link rel="(?:stylesheet|modulepreload)" href|script type="module" src)="(\/[^"]+)"/gu)].map((m) => m[1]!);

base('the sign-in pages are never kept; the hashed files they name are, with the Worker’s own headers still on them', async () => {
  const kept = new Set<string>();
  for (const path of ['/login', '/login/email', '/login/callback']) {
    const page = await head(`${AUTH_ORIGIN}${path}`);
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    const files = named(page.text);
    expect(files.length).toBeGreaterThan(1);
    for (const f of files) kept.add(f);
  }
  for (const file of kept) {
    expect(file, file).toMatch(/^\/assets\/(?:chunks\/)?[a-z-]+-[A-Z2-7]{8}\.(?:js|css)$/u);
    const res = await head(`${AUTH_ORIGIN}${file}`);
    expect(res.status, file).toBe(200);
    expect(res.headers.get('cache-control'), file).toBe(IMMUTABLE);
    // What apps/api's host adds to every static file is unchanged.
    expect(res.headers.get('content-security-policy'), file).toContain("default-src 'none'");
    expect(res.headers.get('x-content-type-options'), file).toBe('nosniff');
    expect(res.headers.get('cross-origin-resource-policy'), file).toBe('same-origin');
    expect(res.headers.get('set-cookie'), file).toBeNull();
  }
  // The stylesheet's fonts too.
  const sheet = [...kept].find((f) => f.endsWith('.css'))!;
  const fonts = [...(await head(`${AUTH_ORIGIN}${sheet}`)).text.matchAll(/url\(["']?(\.\/files\/[^"')]+\.woff2)["']?\)/gu)].map((m) => new URL(m[1]!, `${AUTH_ORIGIN}${sheet}`).href);
  expect(fonts.length).toBeGreaterThan(0);
  for (const font of fonts) expect((await head(font)).headers.get('cache-control'), font).toBe(IMMUTABLE);
});

base('the rules file is never served, and `vault.js` (one name for every build) is asked for again on every load', async () => {
  expect((await head(`${AUTH_ORIGIN}/_headers`)).status).toBe(404);
  expect((await head(`${VAULT_ORIGIN}/_headers`)).status).toBe(404);
  const vault = await head(`${VAULT_ORIGIN}/vault.js`);
  expect(vault.status).toBe(200);
  expect(vault.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
  // Its first line is still the build id the deploy check reads.
  expect(vault.text.split('\n')[0]).toMatch(/^\/\* hana-build [0-9a-f]{12}(?:-dirty)? \*\/$/u);
});

base('a window that has loaded a sign-in page takes the files it shares with the next page from the browser’s own copy', async ({ context }) => {
  // No request is intercepted in this context (interception switches a browser's cache off). One window, as a
  // sign-in is (Playwright's WebKit shares no copy between two windows of a test's context).
  const page = await context.newPage();
  const sizes = async (path: string): Promise<Map<string, number>> => {
    await page.goto(`${AUTH_ORIGIN}${path}`);
    await page.waitForLoadState('load');
    const entries = await page.evaluate(() =>
      (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
        .filter((e) => /\/assets\/.*\.(?:js|css)$/u.test(new URL(e.name).pathname))
        .map((e) => [new URL(e.name).pathname, e.transferSize] as [string, number]),
    );
    return new Map(entries);
  };
  // As a sign-in goes: the method screen, then the email step's page (the same stylesheet, some of the same chunks).
  const first = await sizes('/login');
  expect(first.size).toBeGreaterThan(1);
  for (const [name, size] of first) expect(size, `${name} came over the network the first time`).toBeGreaterThan(0);
  const second = await sizes('/login/email');
  const shared = [...second].filter(([name]) => first.has(name));
  expect(shared.map(([name]) => name).some((name) => name.endsWith('.css'))).toBe(true);
  expect(shared.length).toBeGreaterThan(1);
  for (const [name, size] of shared) expect(size, `${name} was not asked for again`).toBe(0);
  // Its own files, new to this browser, still come over the network.
  const own = [...second].filter(([name]) => !first.has(name));
  expect(own.length).toBeGreaterThan(0);
  for (const [name, size] of own) expect(size, `${name} is new to this browser`).toBeGreaterThan(0);
});

base('the callback page’s preconnect hints raise no policy violation', async ({ context }) => {
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('console', (m) => {
    if (/content security policy|csp/iu.test(m.text())) problems.push(m.text());
  });
  await context.addInitScript(() => {
    const w = window as unknown as { __csp?: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp!.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });
  await page.goto(`${AUTH_ORIGIN}/login/callback`);
  await page.waitForLoadState('load');
  const hints = await page.evaluate(() => [...document.querySelectorAll('link[rel="preconnect"]')].map((l) => [(l as HTMLLinkElement).href, (l as HTMLLinkElement).crossOrigin]));
  expect(hints.length).toBeGreaterThan(0);
  const csp = (await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')!)).split('; ').find((d) => d.startsWith('connect-src '))!.split(' ');
  for (const [href, cross] of hints) {
    expect(csp).toContain(new URL(href!).origin);
    expect(cross).toBe('anonymous');
  }
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  expect(problems).toEqual([]);
});
