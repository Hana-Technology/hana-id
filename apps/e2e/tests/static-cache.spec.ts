// D994 (cut 8), on the stack's auth and vault origins, served by apps/api's own page hosts over this checkout's build:
// the content-hashed scripts, stylesheet and fonts of the sign-in pages may be kept by a browser for one hour (the
// Tech Lead's choice, 2026-12-09; so the next page of a sign-in asks for none of them again), while every page and
// the rules file are still asked for on every load, so a deploy still reaches every browser at its next page load.
// Each page names its stylesheet, module and chunks with an integrity value, and a browser refuses a copy that isn't
// the build's. The callback page's preconnect hints raise no policy violation.
// The vault (D994's vault change, 2026-12-09): its one script is a content-hashed module too, kept for the same hour
// and named by the vault page with an integrity value; the page and the pointer at `/vault.js` are never kept; a
// changed copy of the module is refused in the three browsers and the vault does not start.
import { type Page, test as base, expect } from '@playwright/test';
import { AUTH_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { newApp, openPartner } from './fixtures.ts';

/** One hour, and nothing used past it without asking again (packages/web build-auth-pages.ts KEPT_CACHE). */
const KEPT = 'public, max-age=3600, must-revalidate';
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
    expect(res.headers.get('cache-control'), file).toBe(KEPT);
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
  for (const font of fonts) expect((await head(font)).headers.get('cache-control'), font).toBe(KEPT);
});

base('the rules files are never served; the pointer at `/vault.js` is asked for again on every load and runs nothing', async () => {
  expect((await head(`${AUTH_ORIGIN}/_headers`)).status).toBe(404);
  expect((await head(`${VAULT_ORIGIN}/_headers`)).status).toBe(404);
  const pointer = await head(`${VAULT_ORIGIN}/vault.js`);
  expect(pointer.status).toBe(200);
  expect(pointer.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
  // Its first line is still the build id the deploy check reads; its second names the module. Two comments, no code.
  const lines = pointer.text.split('\n');
  expect(lines[0]).toMatch(/^\/\* hana-build [0-9a-f]{12}(?:-dirty)? \*\/$/u);
  expect(lines[1]).toMatch(/^\/\* hana-vault-script \/assets\/vault-[A-Z2-7]{8}\.js sha384-[A-Za-z0-9+/]{64} \*\/$/u);
  expect(lines.slice(2)).toEqual(['']);
});

/** The vault page's one script tag, as served for `pk`. */
const vaultTag = async (pk: string): Promise<{ status: number; headers: Headers; html: string; src: string; integrity: string }> => {
  const page = await head(`${VAULT_ORIGIN}/vault?pk=${pk}`);
  const tags = [...page.text.matchAll(/<script type="module" src="([^"]+)"(?: integrity="([^"]+)")?><\/script>/gu)];
  expect(tags).toHaveLength(1);
  return { status: page.status, headers: page.headers, html: page.text, src: tags[0]![1]!, integrity: tags[0]![2] ?? '' };
};

base('the vault page is never kept and names one script: the build’s hashed module, by the pointer’s path and integrity value; the module is kept for the hour with the Worker’s headers', async () => {
  const app = await newApp();
  const page = await vaultTag(app.pk);
  expect(page.status).toBe(200);
  expect(page.headers.get('cache-control')).toBe('no-store');
  // The page's policy is what it was: the module is same-origin, under `script-src 'self'`.
  expect(page.headers.get('content-security-policy')).toContain("default-src 'none'; script-src 'self'; style-src 'self'");
  expect(page.html.match(/<script /gu)).toHaveLength(2);
  expect(page.html).not.toContain('src="/vault.js"');
  expect(page.src).toMatch(/^\/assets\/vault-[A-Z2-7]{8}\.js$/u);
  const pointer = (await head(`${VAULT_ORIGIN}/vault.js`)).text;
  expect(pointer.split('\n')[1]).toBe(`/* hana-vault-script ${page.src} ${page.integrity} */`);
  const res = await fetch(`${VAULT_ORIGIN}${page.src}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe(KEPT);
  expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  expect(res.headers.get('set-cookie')).toBeNull();
  // The value on the tag is the sha384 of exactly the bytes served.
  expect(`sha384-${Buffer.from(await crypto.subtle.digest('SHA-384', bytes)).toString('base64')}`).toBe(page.integrity);
  // The module starts with the build id, then the asset epoch.
  expect(new TextDecoder().decode(bytes.subarray(0, 80)).split('\n').slice(0, 2)).toEqual([expect.stringMatching(/^\/\* hana-build [0-9a-f]{12}(?:-dirty)? \*\/$/u), expect.stringMatching(/^\/\* hana-assets \d+ \*\/$/u)]);
  // An app the origin serves no page to gets no script tag at all, as before.
  expect((await head(`${VAULT_ORIGIN}/vault?pk=pk_test_${'1'.repeat(24)}`)).text).not.toContain('<script');
});

base('the vault as built starts under its integrity value, and a second load of the vault takes the module from the browser’s own copy', async ({ context }) => {
  // No request is intercepted in this context (interception switches a browser's cache off).
  const app = await newApp();
  const page = await context.newPage();
  const vaultScript = async (): Promise<{ transferSize: number; duration: number }[]> => {
    const frame = page.frames().find((f) => f.url().startsWith(`${VAULT_ORIGIN}/vault?`));
    expect(frame, 'the vault frame').toBeTruthy();
    return frame!.evaluate(() =>
      (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
        .filter((e) => /^\/assets\/vault-[A-Z2-7]{8}\.js$/u.test(new URL(e.name).pathname))
        .map((e) => ({ transferSize: e.transferSize, duration: e.duration })),
    );
  };
  // `ok`: the vault ran and answered the SDK, so the module passed its integrity value.
  expect(await openPartner(page, app)).toBe('ok');
  const first = await vaultScript();
  expect(first).toHaveLength(1);
  expect(first[0]!.transferSize, 'the module came over the network the first time').toBeGreaterThan(0);
  expect(await openPartner(page, app)).toBe('ok');
  const second = await vaultScript();
  expect(second).toHaveLength(1);
  expect(second[0]!.transferSize, 'the module was not asked for again').toBe(0);
});

base('a changed vault module is refused: the vault does not start and the partner page gets vault_unavailable', async ({ page }) => {
  const app = await newApp();
  const { src } = await vaultTag(app.pk);
  let served = 0;
  await page.route(`${VAULT_ORIGIN}${src}`, async (route) => {
    served += 1;
    const res = await route.fetch();
    await route.fulfill({ response: res, body: `${await res.text()}\n/* not the build's */\n` });
  });
  expect(await openPartner(page, app)).toBe('error');
  expect(await page.evaluate(() => (window as unknown as { e2e: { readyError: string } }).e2e.readyError)).toBe('vault_unavailable');
  // The changed file did reach the browser (each of the SDK's two frames asked for it): it was refused, not missing.
  expect(served).toBeGreaterThan(0);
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

// D994: the integrity values. A copy of a file that is not the build's (kept from a bad deploy, or changed on the
// way) is refused by the browser: the page stays empty rather than running it. Each test changes one answer for its
// own page only (`page.route`); nothing on the stack is touched.
/** The style rules in force (a refused stylesheet has none, however a browser lists it). */
const rules = (page: Page): Promise<number> =>
  page.evaluate(() =>
    [...document.styleSheets].reduce((n, sheet) => {
      try {
        return n + sheet.cssRules.length;
      } catch {
        return n;
      }
    }, 0),
  );
const rendered = (page: Page): Promise<number> => page.evaluate(() => [...document.querySelectorAll('#app > *')].filter((e) => e.tagName !== 'NOSCRIPT').length);

/** Loads /login with one more line at the end of the file at `target(html)`; the HTML itself is the stack's. */
async function loginWithChanged(page: Page, target: (html: string) => string): Promise<{ url: string; failed: string[] }> {
  const html = (await head(`${AUTH_ORIGIN}/login`)).text;
  const url = target(html);
  expect(url).toMatch(/^\/assets\//u);
  const failed: string[] = [];
  page.on('requestfailed', (r) => failed.push(new URL(r.url()).pathname));
  await page.route(`${AUTH_ORIGIN}${url}`, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: `${await res.text()}\n/* not the build's */\n` });
  });
  await page.goto(`${AUTH_ORIGIN}/login`);
  await page.waitForLoadState('load');
  return { url, failed };
}

base('the page as built runs: its module, chunks and stylesheet pass their integrity values', async ({ page }) => {
  await page.goto(`${AUTH_ORIGIN}/login`);
  await expect.poll(() => rendered(page)).toBeGreaterThan(0);
  expect(await rules(page)).toBeGreaterThan(10);
  const tags = await page.evaluate(() => [...document.querySelectorAll('link[rel="stylesheet"], link[rel="modulepreload"], script[type="module"]')].map((e) => (e as HTMLLinkElement | HTMLScriptElement).integrity));
  expect(tags.length).toBeGreaterThan(2);
  for (const value of tags) expect(value).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/u);
});

base('a changed module is refused: the page stays empty', async ({ page }) => {
  await loginWithChanged(page, (html) => /<script type="module" src="([^"]+)"/u.exec(html)![1]!);
  expect(await rendered(page)).toBe(0);
});

base('a changed chunk (named by a modulepreload link): refused in Chromium; Firefox and WebKit don’t apply the link’s value to the module’s import', async ({ page, browserName }) => {
  await loginWithChanged(page, (html) => /<link rel="modulepreload" href="([^"]+)"/u.exec(html)![1]!);
  if (browserName === 'chromium') {
    expect(await rendered(page)).toBe(0);
    return;
  }
  // The known gap (docs/security.md "Sign-in speed in the browser", D994): in these two browsers a chunk is covered
  // by the one-hour lifetime only. If this starts failing, the browser has begun to cover chunks: say so there.
  await expect.poll(() => rendered(page)).toBeGreaterThan(0);
});

base('a changed stylesheet is refused: no stylesheet is applied', async ({ page }) => {
  await loginWithChanged(page, (html) => /<link rel="stylesheet" href="([^"]+)"/u.exec(html)![1]!);
  expect(await rules(page)).toBe(0);
});
