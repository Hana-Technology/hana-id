// deploy-check's integrity read (D994, lib/deploy-check-integrity.ts): every script and stylesheet the deployed auth
// pages name must be, byte for byte, the file whose sha384 the page's tag carries, or browsers refuse it and sign-in
// pages stay empty or unstyled. A fake auth origin; no network.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Manifest, loadEnv, repoRoot } from '@hana-id/env';
import { buildMeta, vaultBanner, vaultPointer } from '@hana-id/env/build-id';
import { describe, expect, it } from 'vitest';
import { deployCheck } from '../lib/deploy-check.ts';
import { AUTH_PAGE_PATHS, FILE_LIMIT, MAX_NAMED_FILES, MISMATCH_CAUSE, PAGE_LIMIT, VAULT_MISMATCH_CAUSE, checkPageIntegrity, checkVaultIntegrity, namedFiles, sha384Of } from '../lib/deploy-check-integrity.ts';

const AUTH = 'https://auth.example.test';
const ID = '0485faa1c2d3';
const bytes = (text: string) => new TextEncoder().encode(text);

const CSS = '/assets/auth-AAAAAAAA.css';
const SHARED = '/assets/chunks/chunk-BBBBBBBB.js';
const entryOf = (page: string) => `/assets/${page.slice(1).replaceAll('/', '-')}-CCCCCCCC.js`;

/** A deployed auth origin as the build writes it: ten pages, one stylesheet, one shared chunk, a module per page. */
function site() {
  const files = new Map<string, Uint8Array>([
    [CSS, bytes('/* hana-assets 1 */\nbody{margin:0}')],
    [SHARED, bytes('/* hana-assets 1 */\nexport const a=1;')],
  ]);
  for (const page of AUTH_PAGE_PATHS) files.set(entryOf(page), bytes(`/* hana-assets 1 */\nimport{a}from"./chunks/chunk-BBBBBBBB.js";console.log(a,${JSON.stringify(page)});`));
  const html = (page: string, f: Map<string, Uint8Array> = files) =>
    [
      '<!doctype html>',
      '<html lang="en" translate="no">',
      '<head>',
      '<meta charset="utf-8">',
      buildMeta(ID),
      '<link rel="preconnect" href="https://api.example.test" crossorigin>',
      `<link rel="stylesheet" href="${CSS}" integrity="${sha384Of(f.get(CSS)!)}">`,
      `<link rel="modulepreload" href="${SHARED}" integrity="${sha384Of(f.get(SHARED)!)}">`,
      `<script type="module" src="${entryOf(page)}" integrity="${sha384Of(f.get(entryOf(page))!)}"></script>`,
      '</head>',
      '<body><div id="app"></div></body>',
      '</html>',
    ].join('\n');
  const pages = new Map(AUTH_PAGE_PATHS.map((p) => [p, html(p)]));
  return { files, pages };
}

type Answer = () => Response | Promise<Response>;
function serve(s: ReturnType<typeof site>, over: Record<string, Answer> = {}) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, init: init ?? {} });
    if (!url.startsWith(`${AUTH}/`)) return new Response('other origin', { status: 404 });
    const path = url.slice(AUTH.length);
    if (over[path]) return over[path]();
    const page = s.pages.get(path);
    if (page !== undefined) return new Response(page, { headers: { 'content-type': 'text/html' } });
    const file = s.files.get(path);
    return file ? new Response(Buffer.from(file)) : new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchFn, seen, paths: () => seen.map((x) => x.url.slice(AUTH.length)) };
}

describe('AUTH_PAGE_PATHS', () => {
  it('is the web package’s list of auth pages (a page added there is read here)', () => {
    const source = readFileSync(join(repoRoot, 'packages/web/src/auth/pages.ts'), 'utf8');
    const list = source.slice(source.indexOf('export const AUTH_PAGES'), source.indexOf(']);', source.indexOf('export const AUTH_PAGES')));
    const paths = [...list.matchAll(/\bpath: '([^']+)'/gu)].map((m) => m[1]);
    expect(paths.length).toBeGreaterThan(5);
    expect([...AUTH_PAGE_PATHS]).toEqual(paths);
  });
});

describe('namedFiles', () => {
  it('takes the tags that load a script or stylesheet, with their values; hints and meta tags are not files', () => {
    const s = site();
    expect(namedFiles(s.pages.get('/login')!)).toEqual([
      { path: CSS, integrity: sha384Of(s.files.get(CSS)!) },
      { path: SHARED, integrity: sha384Of(s.files.get(SHARED)!) },
      { path: entryOf('/login'), integrity: sha384Of(s.files.get(entryOf('/login'))!) },
    ]);
  });

  it('reads attributes in any order and case, and a tag without a value as null', () => {
    expect(namedFiles('<LINK integrity="sha384-x" href="/assets/a.css" REL="stylesheet"><script src="/assets/b.js" type="module"></script><link rel="icon" href="/i.png"><script>1</script>')).toEqual([
      { path: '/assets/a.css', integrity: 'sha384-x' },
      { path: '/assets/b.js', integrity: null },
    ]);
  });
});

describe('checkPageIntegrity', () => {
  it('every file matches: one line, no failure; each page and each named file is fetched once, with GETs only', async () => {
    const s = site();
    const { fetchFn, seen, paths } = serve(s);
    const r = await checkPageIntegrity(`${AUTH}/`, fetchFn);
    expect(r.failures).toEqual([]);
    expect(r.notes).toEqual([]);
    expect(r.lines).toEqual([`  auth integrity  ${s.files.size} scripts and stylesheets named by ${AUTH_PAGE_PATHS.length} pages match their integrity values (${AUTH})`]);
    expect(paths().sort()).toEqual([...AUTH_PAGE_PATHS, ...s.files.keys()].sort());
    for (const { init } of seen) {
      expect(init.method ?? 'GET').toBe('GET');
      expect(init.body).toBeUndefined();
      expect(init.redirect).toBe('manual');
      expect(init.headers).toMatchObject({ 'user-agent': 'hana-deploy-check', 'cache-control': 'no-cache' });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it.each([
    ['a page’s module', entryOf('/login/callback'), '/login/callback'],
    ['the shared chunk', SHARED, '/login, /login/email, /login/callback and 7 more'],
    ['the stylesheet', CSS, '/login, /login/email, /login/callback and 7 more'],
  ])('%s rewritten on the way: the run fails, naming the file, its pages and the likely cause; nothing of the answer is printed', async (_, path, by) => {
    const s = site();
    const rewritten = `${Buffer.from(s.files.get(path)!).toString('utf8')}\n/* minified-by-somebody SECRET-LOOKING-TEXT */`;
    const r = await checkPageIntegrity(AUTH, serve(s, { [path]: () => new Response(rewritten) }).fetchFn);
    expect(r.failures).toEqual([`auth integrity: ${path} (named by ${by}) is not the file its page names: the served bytes do not match the page's integrity value. ${MISMATCH_CAUSE}`]);
    expect(r.lines).toEqual([]);
    expect(MISMATCH_CAUSE).toMatch(/rewrote the file/u);
    expect(MISMATCH_CAUSE).toMatch(/stays empty.*unstyled/u);
    expect(JSON.stringify(r)).not.toContain('SECRET-LOOKING-TEXT');
  });

  it('the comparison is of the bytes as a browser sees them: one changed byte is a mismatch', async () => {
    const s = site();
    const one = Uint8Array.from(s.files.get(SHARED)!);
    one[one.length - 1] = one[one.length - 1]! ^ 1;
    expect((await checkPageIntegrity(AUTH, serve(s, { [SHARED]: () => new Response(one) }).fetchFn)).failures).toHaveLength(1);
  });

  it('a named file that can’t be read fails the run with a fixed phrase: missing, redirected, unreachable, too large', async () => {
    const s = site();
    const cases: [Answer, string][] = [
      [() => new Response('gone', { status: 404 }), 'HTTP 404'],
      [() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/x.js' } }), 'redirected (HTTP 302)'],
      [() => Promise.reject(new Error('socket hang up at 10.0.0.1')), 'unreachable'],
      [() => new Response(new Uint8Array(FILE_LIMIT + 1)), 'answer too large'],
    ];
    for (const [answer, why] of cases) {
      const r = await checkPageIntegrity(AUTH, serve(s, { [SHARED]: answer }).fetchFn);
      expect(r.failures, why).toEqual([`auth integrity: ${SHARED} (named by /login, /login/email, /login/callback and 7 more) could not be read (${why}): a browser gets no such file`]);
      expect(JSON.stringify(r)).not.toMatch(/elsewhere|10\.0\.0\.1/u);
    }
  });

  it('a page that can’t be read fails the run; the other pages’ files are still compared', async () => {
    const s = site();
    const { fetchFn, paths } = serve(s, { '/approve': () => new Response('down', { status: 503 }), '/home': () => new Response('x'.repeat(PAGE_LIMIT + 1)) });
    const r = await checkPageIntegrity(AUTH, fetchFn);
    expect(r.failures).toEqual(['auth integrity: /approve could not be read (HTTP 503)', 'auth integrity: /home could not be read (answer too large)']);
    expect(paths()).toContain(SHARED);
    expect(paths()).not.toContain(entryOf('/approve'));
  });

  it('pages without any value: a failure after a deploy; a note for --skip-head (a build from before D994 is what runs)', async () => {
    const s = site();
    for (const [page, html] of s.pages) s.pages.set(page, html.replaceAll(/ integrity="[^"]*"/gu, ''));
    const after = serve(s);
    expect(await checkPageIntegrity(AUTH, after.fetchFn)).toEqual({ lines: [], failures: ['auth integrity: the auth pages carry no integrity values: built before D994, or not by the web build'], notes: [] });
    // Nothing to compare: no file is fetched.
    expect(after.paths().sort()).toEqual([...AUTH_PAGE_PATHS].sort());
    expect(await checkPageIntegrity(AUTH, serve(s).fetchFn, { skipHead: true })).toEqual({ lines: [], failures: [], notes: ['the auth pages carry no integrity values: deployed from a build before D994; nothing compared'] });
  });

  it('some pages without values is a failure either way (the pages are from two builds)', async () => {
    const s = site();
    s.pages.set('/export', s.pages.get('/export')!.replaceAll(/ integrity="[^"]*"/gu, ''));
    for (const skipHead of [false, true]) {
      const r = await checkPageIntegrity(AUTH, serve(s).fetchFn, { skipHead });
      expect(r.failures).toEqual(['auth integrity: no integrity values in /export: built before D994, or not by the web build']);
      expect(r.notes).toEqual([]);
    }
  });

  it('a tag the build would not write fails the run: no value, not a sha384 value, a file outside /assets (never fetched, never printed)', async () => {
    const s = site();
    const login = s.pages.get('/login')!;
    const value = sha384Of(s.files.get(SHARED)!);
    const cases: [string, string][] = [
      [login.replace(`href="${SHARED}" integrity="${value}"`, `href="${SHARED}"`), `auth integrity: /login names ${SHARED} with no integrity value`],
      [login.replace(value, 'sha256-abc'), `auth integrity: /login names ${SHARED} with something that is not a sha384 integrity value`],
      [login.replace(`href="${SHARED}"`, 'href="https://evil.example/x.js"'), "auth integrity: /login loads a script or stylesheet that is not one of the build's files under /assets"],
      [login.replace(`href="${SHARED}"`, 'href="/assets/../vault.js"'), "auth integrity: /login loads a script or stylesheet that is not one of the build's files under /assets"],
    ];
    for (const [html, want] of cases) {
      s.pages.set('/login', html);
      const { fetchFn, seen } = serve(s);
      const r = await checkPageIntegrity(AUTH, fetchFn);
      expect(r.failures, want).toEqual([want]);
      expect(seen.every((x) => x.url.startsWith(`${AUTH}/`) && !x.url.includes('..'))).toBe(true);
      expect(JSON.stringify(r)).not.toContain('evil.example');
    }
  });

  it(`at most ${MAX_NAMED_FILES} named files: one more fails the run with "too many files named", and none is fetched`, async () => {
    expect(MAX_NAMED_FILES).toBe(100);
    const value = sha384Of(bytes('x'));
    const links = (n: number) => Array.from({ length: n }, (_, i) => `<link rel="modulepreload" href="/assets/chunks/chunk-${String(i).padStart(4, '0')}.js" integrity="${value}">`).join('');
    // The site's own files are 12 (a stylesheet, a chunk, ten modules): 88 more is the cap, 89 more is over it.
    const s = site();
    expect(s.files.size).toBe(12);
    s.pages.set('/login', s.pages.get('/login')!.replace('</head>', `${links(MAX_NAMED_FILES - 12 + 1)}</head>`));
    const over = serve(s);
    const r = await checkPageIntegrity(AUTH, over.fetchFn);
    expect(r.failures).toEqual([`auth integrity: too many files named (101; at most 100): the pages are not the web build's, none was fetched`]);
    expect(r.lines).toEqual([]);
    expect(over.paths().sort()).toEqual([...AUTH_PAGE_PATHS].sort());
    // Exactly the cap is read (each of the 88 is a 404 here, which is its own failure, not this one).
    s.pages.set('/login', site().pages.get('/login')!.replace('</head>', `${links(MAX_NAMED_FILES - 12)}</head>`));
    const at = serve(s);
    const atCap = await checkPageIntegrity(AUTH, at.fetchFn);
    expect(atCap.failures.some((f) => f.includes('too many files named'))).toBe(false);
    expect(atCap.failures).toHaveLength(MAX_NAMED_FILES - 12);
    expect(at.paths()).toHaveLength(AUTH_PAGE_PATHS.length + MAX_NAMED_FILES);
  });

  it('two pages naming one file with different values fail the run', async () => {
    const s = site();
    const other = sha384Of(bytes('another build'));
    s.pages.set('/export', s.pages.get('/export')!.replace(sha384Of(s.files.get(CSS)!), other));
    const r = await checkPageIntegrity(AUTH, serve(s).fetchFn);
    expect(r.failures).toEqual([`auth integrity: /export and /login name ${CSS} with different integrity values: the pages come from different builds`]);
  });
});

const VAULT = 'https://vault.example.test';
const PK = 'pk_test_1111111111111111';
/** A deployed vault origin as the build and the vault Worker leave it: the pointer, the module, and an app's page. */
function vaultSite(over: Record<string, Answer> = {}) {
  const module = bytes(`${vaultBanner(ID)}\n/* hana-assets 1 */\nvar a=1;`);
  const ref = { path: '/assets/vault-ABCD2345.js', integrity: sha384Of(module) };
  const page = `<!doctype html>\n<head>\n<script type="application/json" id="hana-config">{"v":1}</script>\n<script type="module" src="${ref.path}" integrity="${ref.integrity}"></script>\n</head>`;
  const seen: string[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    const url = String(input);
    seen.push(url);
    const path = url.slice(VAULT.length);
    if (over[path]) return over[path]();
    if (path === '/.well-known/hana-build') return Response.json({ build: ID });
    if (path === '/vault.js') return new Response(vaultPointer(ID, ref));
    if (path === ref.path) return new Response(Buffer.from(module));
    if (path === `/vault?pk=${PK}`) return new Response(page, { headers: { 'content-type': 'text/html' } });
    return new Response('not found', { status: path.startsWith('/vault?') ? 403 : 404 });
  }) as typeof fetch;
  return { fetchFn, seen, ref, module, page };
}

describe('checkVaultIntegrity (D994’s vault change): the vault’s module against the value its page names it with', () => {
  it('reads the pointer, then the module it names, then an app’s page: three GETs, all matching', async () => {
    const v = vaultSite();
    const r = await checkVaultIntegrity(`${VAULT}/`, v.fetchFn, { pagePk: PK });
    expect(r).toEqual({ lines: [`  vault integrity  ${v.ref.path} matches the integrity value /vault.js names it with; a vault page names it with that value (${VAULT})`], failures: [], notes: [] });
    expect(v.seen).toEqual([`${VAULT}/vault.js`, `${VAULT}${v.ref.path}`, `${VAULT}/vault?pk=${PK}`]);
  });

  it('without a public test app key the page is not read, and a note says so', async () => {
    const v = vaultSite();
    const r = await checkVaultIntegrity(VAULT, v.fetchFn);
    expect(r.failures).toEqual([]);
    expect(r.lines).toEqual([`  vault integrity  ${v.ref.path} matches the integrity value /vault.js names it with (${VAULT})`]);
    expect(r.notes).toEqual([expect.stringContaining("the vault page's own tag was not read")]);
    expect(v.seen).toHaveLength(2);
  });

  it('a module rewritten on the way fails the run and says what browsers do', async () => {
    const v = vaultSite();
    const changed = vaultSite({ [v.ref.path]: () => new Response(`${Buffer.from(v.module).toString('utf8')}\n/* minified by something */`) });
    const r = await checkVaultIntegrity(VAULT, changed.fetchFn, { pagePk: PK });
    expect(r.failures).toEqual([`vault integrity: ${v.ref.path} is not the file the vault page names: the served bytes do not match the integrity value. ${VAULT_MISMATCH_CAUSE}`]);
    expect(r.lines).toEqual([]);
  });

  it('a module that is missing, redirected or too large fails, never a pass', async () => {
    const v = vaultSite();
    for (const [answer, problem] of [
      [() => new Response('nope', { status: 404 }), 'HTTP 404'],
      [() => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }), 'redirected (HTTP 302)'],
      [() => new Response('x'.repeat(FILE_LIMIT + 1)), 'answer too large'],
    ] as const) {
      const r = await checkVaultIntegrity(VAULT, vaultSite({ [v.ref.path]: answer }).fetchFn);
      expect(r.failures, problem).toEqual([`vault integrity: ${v.ref.path} (named by /vault.js) could not be read (${problem}): a browser gets no vault script`]);
      expect(r.lines).toEqual([]);
    }
    const down = await checkVaultIntegrity(VAULT, vaultSite({ '/vault.js': () => new Response('x', { status: 503 }) }).fetchFn);
    expect(down.failures).toEqual(['vault integrity: /vault.js could not be read (HTTP 503)']);
  });

  it('a module of matching bytes that does not start with the pointer’s build id is not the web build’s', async () => {
    const other = bytes(`${vaultBanner('111111111111')}\nvar a=1;`);
    const ref = { path: '/assets/vault-ABCD2345.js', integrity: sha384Of(other) };
    const v = vaultSite({ '/vault.js': () => new Response(vaultPointer(ID, ref)), [ref.path]: () => new Response(Buffer.from(other)) });
    expect((await checkVaultIntegrity(VAULT, v.fetchFn)).failures).toEqual([`vault integrity: ${ref.path} does not start with the build id /vault.js names: not the web build's module`]);
  });

  it('--skip-head, old files under a new vault Worker (every vault page 503): a failure; the test app refused (403) or the page unreadable otherwise: notes', async () => {
    const old = () => new Response(`${vaultBanner(ID)}\nvar a=1;${'x'.repeat(100_000)}`);
    const note = "/vault.js is not a pointer to a content-hashed module: deployed from a build before the vault's script was hash-named (D994); nothing compared";
    const refused = await checkVaultIntegrity(VAULT, vaultSite({ '/vault.js': old, [`/vault?pk=${PK}`]: () => new Response('<!doctype html>', { status: 503 }) }).fetchFn, { skipHead: true, pagePk: PK });
    expect(refused.lines).toEqual([]);
    expect(refused.notes).toEqual([note]);
    expect(refused.failures).toEqual(["vault integrity: the vault page answers HTTP 503 over files from before the vault's script was hash-named (D994): the vault Worker is newer than its files, or the API cannot be reached; no vault starts (deploy the pages again by their script)"]);
    for (const status of [403, 500]) {
      const r = await checkVaultIntegrity(VAULT, vaultSite({ '/vault.js': old, [`/vault?pk=${PK}`]: () => new Response('no', { status }) }).fetchFn, { skipHead: true, pagePk: PK });
      expect(r, String(status)).toEqual({ lines: [], failures: [], notes: [note, `the vault page was not read (HTTP ${status})`] });
    }
  });

  it('a bundle from before the change at /vault.js: a note with --skip-head, a failure without; anything else there always fails', async () => {
    const old = () => new Response(`${vaultBanner(ID)}\nvar a=1;${'x'.repeat(100_000)}`);
    const before = await checkVaultIntegrity(VAULT, vaultSite({ '/vault.js': old }).fetchFn, { skipHead: true, pagePk: PK });
    expect(before).toEqual({ lines: [], failures: [], notes: ["/vault.js is not a pointer to a content-hashed module: deployed from a build before the vault's script was hash-named (D994); nothing compared"] });
    // The page was asked for too (an old Worker over old files answers it; its tag is the old one, not compared).
    const oldPage = () => new Response('<script type="module" src="/vault.js"></script>', { headers: { 'content-type': 'text/html' } });
    const whole = vaultSite({ '/vault.js': old, [`/vault?pk=${PK}`]: oldPage });
    expect(await checkVaultIntegrity(VAULT, whole.fetchFn, { skipHead: true, pagePk: PK })).toEqual(before);
    expect(whole.seen).toEqual([`${VAULT}/vault.js`, `${VAULT}/vault?pk=${PK}`]);
    // Without a key there is nothing to ask with: the note alone, one GET.
    const noKey = vaultSite({ '/vault.js': old });
    expect(await checkVaultIntegrity(VAULT, noKey.fetchFn, { skipHead: true })).toEqual(before);
    expect(noKey.seen).toEqual([`${VAULT}/vault.js`]);
    const now = await checkVaultIntegrity(VAULT, vaultSite({ '/vault.js': old }).fetchFn, { pagePk: PK });
    expect(now.failures).toEqual(["vault integrity: /vault.js is not a pointer to a content-hashed module: built before the vault's script was hash-named (D994), or not by the web build"]);
    for (const body of ['export {}', '', `${vaultPointer(ID, vaultSite().ref)}export{};`]) {
      const r = await checkVaultIntegrity(VAULT, vaultSite({ '/vault.js': () => new Response(body) }).fetchFn, { skipHead: body !== `${vaultPointer(ID, vaultSite().ref)}export{};` });
      expect(r.failures, body).toHaveLength(1);
    }
  });

  it('the page: another tag than the pointer’s, a second script, or no value fails; 403 for that app is a note; 503 fails and names a half-done deploy', async () => {
    const v = vaultSite();
    const pages = [v.page.replace(v.ref.integrity, sha384Of(bytes('another'))), v.page.replace(v.ref.path, '/vault.js'), v.page.replace(/ integrity="[^"]*"/u, ''), `${v.page}<script src="/assets/other.js"></script>`, '<!doctype html>'];
    for (const html of pages) {
      const r = await checkVaultIntegrity(VAULT, vaultSite({ [`/vault?pk=${PK}`]: () => new Response(html) }).fetchFn, { pagePk: PK });
      expect(r.failures, html).toEqual([`vault integrity: the vault page does not name ${v.ref.path} with the integrity value /vault.js gives: the page and the pointer disagree (deploy the pages again)`]);
      expect(r.lines).toEqual([]);
    }
    const gone = await checkVaultIntegrity(VAULT, vaultSite({ [`/vault?pk=${PK}`]: () => new Response('', { status: 403 }) }).fetchFn, { pagePk: PK });
    expect(gone.failures).toEqual([]);
    expect(gone.notes).toEqual([expect.stringContaining('gets no vault page here (HTTP 403)')]);
    expect(gone.lines).toHaveLength(1);
    const half = await checkVaultIntegrity(VAULT, vaultSite({ [`/vault?pk=${PK}`]: () => new Response('', { status: 503 }) }).fetchFn, { pagePk: PK });
    expect(half.failures).toEqual(['vault integrity: the vault page could not be read (HTTP 503): if HTTP 503, the API and the vault Worker may be from different deploys (deploy both)']);
  });

  it('prints nothing an answer chose: a pointer naming another origin or another path is not a pointer', async () => {
    const v = vaultSite();
    for (const path of ['https://evil.example/assets/vault-ABCD2345.js', '/assets/x.js', '/vault.js']) {
      const body = vaultPointer(ID, v.ref).replace(v.ref.path, path);
      const r = await checkVaultIntegrity(VAULT, vaultSite({ '/vault.js': () => new Response(body) }).fetchFn);
      expect(r.failures.join(' ')).not.toContain(path === '/vault.js' ? 'evil' : path);
      expect(r.failures).toHaveLength(1);
      expect(r.lines).toEqual([]);
    }
  });
});

describe('deployCheck reads it with the pages group', () => {
  const sandbox = loadEnv('sandbox-dev');
  const m: Manifest = { ...sandbox, apiUrl: 'https://api.example.test', vaultOrigin: 'https://vault.example.test', authOrigin: AUTH, near: { ...sandbox.near, demoStampsPublishableKey: PK } };
  /** The auth origin above, plus the other pieces of the pages group, all on build `ID`. */
  function env(s: ReturnType<typeof site>, over: Record<string, Answer> = {}, vaultOver?: typeof fetch) {
    const auth = serve(s, { '/.well-known/hana-build': () => Response.json({ build: ID }), ...over });
    const seen: string[] = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      seen.push(url);
      if (url === `${VAULT}/.well-known/hana-build`) return Response.json({ build: ID });
      if (url.startsWith(`${VAULT}/`)) return (vaultOver ?? vaultSite().fetchFn)(input, init);
      return auth.fetchFn(input, init);
    }) as typeof fetch;
    return { fetchFn, seen };
  }
  const run = async (argv: string[], fetchFn: typeof fetch) => {
    const lines: string[] = [];
    const code = await deployCheck(argv, { fetch: fetchFn, localBuild: () => ({ id: ID, commit: ID, dirty: false, head: `${ID}${'0'.repeat(28)}` }), loadManifest: () => m, log: (l) => lines.push(l), env: {} });
    return { code, out: lines.join('\n') };
  };

  it('exit 0 and its line when every file matches', async () => {
    const s = site();
    const { code, out } = await run(['sandbox-dev', '--only', 'pages'], env(s).fetchFn);
    expect(out).toContain(`auth integrity  ${s.files.size} scripts and stylesheets named by ${AUTH_PAGE_PATHS.length} pages match their integrity values (${AUTH})`);
    expect(code, out).toBe(0);
  });

  it('exit 1 with a FAIL line when a file was rewritten, though every build id agrees', async () => {
    const s = site();
    const { code, out } = await run(['sandbox-dev', '--only', 'pages'], env(s, { [CSS]: () => new Response('body{margin:0}') }).fetchFn);
    expect(code).toBe(1);
    expect(out).toMatch(new RegExp(`auth pages\\s+${ID}`, 'u'));
    expect(out).toContain(`FAIL: auth integrity: ${CSS} (named by /login, /login/email, /login/callback and 7 more) is not the file its page names`);
    expect(out).toContain('1 failure(s)');
  });

  it('--skip-head over a build from before D994: a note, exit 0; without it, a failure', async () => {
    const s = site();
    for (const [page, html] of s.pages) s.pages.set(page, html.replaceAll(/ integrity="[^"]*"/gu, ''));
    const before = await run(['sandbox-dev', '--only', 'pages', '--skip-head'], env(s).fetchFn);
    expect(before.out).toContain('note: the auth pages carry no integrity values: deployed from a build before D994; nothing compared');
    expect(before.code, before.out).toBe(0);
    const after = await run(['sandbox-dev', '--only', 'pages'], env(s).fetchFn);
    expect(after.code).toBe(1);
    expect(after.out).toContain('FAIL: auth integrity: the auth pages carry no integrity values');
  });

  it('a run that does not read the pages group reads none of it', async () => {
    const { fetchFn, seen } = env(site());
    await run(['sandbox-dev', '--only', 'api'], fetchFn);
    expect(seen.filter((u) => u.startsWith(AUTH) || u.startsWith(VAULT))).toEqual([]);
  });

  it('the vault: its line with the manifest’s public test app key; exit 1 when its module was rewritten, though every build id agrees', async () => {
    const v = vaultSite();
    const ok = await run(['sandbox-dev', '--only', 'pages'], env(site()).fetchFn);
    expect(ok.out).toContain(`vault integrity  ${v.ref.path} matches the integrity value /vault.js names it with; a vault page names it with that value (${VAULT})`);
    expect(ok.out).toMatch(new RegExp(`vault bundle\\s+${ID}`, 'u'));
    expect(ok.code, ok.out).toBe(0);
    const changed = vaultSite({ [v.ref.path]: () => new Response('var a=2;') });
    const bad = await run(['sandbox-dev', '--only', 'pages'], env(site(), {}, changed.fetchFn).fetchFn);
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(new RegExp(`vault bundle\\s+${ID}`, 'u'));
    expect(bad.out).toContain(`FAIL: vault integrity: ${v.ref.path} is not the file the vault page names`);
  });

  it('the vault, --skip-head over a build from before the change: a note, exit 0; without it, a failure', async () => {
    const old = vaultSite({ '/vault.js': () => new Response(`${vaultBanner(ID)}\nvar a=1;`) });
    const before = await run(['sandbox-dev', '--only', 'pages', '--skip-head'], env(site(), {}, old.fetchFn).fetchFn);
    expect(before.out).toContain('note: /vault.js is not a pointer to a content-hashed module');
    expect(before.code, before.out).toBe(0);
    const after = await run(['sandbox-dev', '--only', 'pages'], env(site(), {}, old.fetchFn).fetchFn);
    expect(after.code).toBe(1);
    expect(after.out).toContain('FAIL: vault integrity: /vault.js is not a pointer');
  });
});
