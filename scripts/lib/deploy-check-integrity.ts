// deploy-check's integrity read (D994): do the scripts and stylesheets the deployed auth origin serves match the
// integrity values its own pages name them with? Each auth page names its stylesheet, its module and the module's
// chunks with `integrity="sha384-…"` (packages/web scripts/build-auth-pages.ts). A browser refuses a file whose bytes
// don't match: a refused script leaves that sign-in page empty, a refused stylesheet leaves the pages unstyled. So
// anything that rewrites a script or stylesheet between the build and the browser (a Cloudflare setting that edits
// them, a proxy in front) breaks sign-in for everyone, and nothing else in deploy-check would show it: the build ids
// would all still agree.
//
// What it does: reads every auth page's HTML, takes each tag that loads a script or stylesheet, fetches each named
// file once (the pages share most of them: about 40 GETs a run), and compares the sha384 of the bytes as a browser
// would see them (after any content-encoding) with the value on the tag. A mismatch fails the run and names the file.
//
// The vault origin (D994's vault change, 2026-12-09; `checkVaultIntegrity`): the vault page names one module,
// `/assets/vault-<hash>.js`, with an integrity value. The page itself needs an app's key, so the read starts from what
// the vault origin's Worker writes that tag from: the build's pointer at `/vault.js` (two comment lines: the build id,
// then the module's path and value). It fetches the module, compares its bytes' sha384 with the pointer's value, and
// checks the module's first line carries the pointer's build id. A refused vault script means no wallet works for
// anyone, with every build id still agreeing. When the manifest names a public test app key
// (`near.demoStampsPublishableKey`), it also reads that app's vault page and checks its one script tag is the
// pointer's (which also catches the API and the vault Worker disagreeing on the page after a half-done deploy).
//
// It reads public pages and public files only, sends nothing but GETs, and prints only paths that match the build's
// own shape (`/assets/….js|css`), the page paths below, counts and fixed phrases: nothing else from an answer.
import { createHash } from 'node:crypto';
import { VAULT_POINTER_LIMIT, parseVaultBanner, parseVaultPointer } from '@hana-id/env/build-id';

/** The auth pages' paths (packages/web src/auth/pages.ts AUTH_PAGES; a test compares the two lists). */
export const AUTH_PAGE_PATHS: readonly string[] = Object.freeze([
  '/login',
  '/login/email',
  '/login/callback',
  '/approve',
  '/export',
  '/share-email',
  '/home',
  '/home/callback',
  '/email/unlock',
  '/email/confirm',
]);

export const INTEGRITY_TIMEOUT_MS = 10_000;
/** The most read of a page's HTML (a page is a few kB). */
export const PAGE_LIMIT = 65_536;
/** The most read of one script or stylesheet (the largest bundle is under 1 MB). */
export const FILE_LIMIT = 8 * 1024 * 1024;
/** How many files are fetched at once. */
export const FILE_CONCURRENCY = 8;
/** The most files the pages may name between them (the build names about 30): past it nothing is fetched. */
export const MAX_NAMED_FILES = 100;

/** A path the pages' build gives a script or stylesheet: under /assets, the build's characters, no `..`. */
const ASSET_PATH = /^\/assets\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:js|css)$/u;
const SHA384 = /^sha384-[A-Za-z0-9+/]{64}$/u;

export interface NamedFile {
  /** What the tag loads (its `href` or `src`), as written. */
  path: string;
  /** The tag's `integrity` value, or null when it has none. */
  integrity: string | null;
}

/** Every tag of a page that loads a script or a stylesheet: `<script src>`, `<link rel="stylesheet|modulepreload">`. */
export function namedFiles(html: string): NamedFile[] {
  const out: NamedFile[] = [];
  for (const tag of html.matchAll(/<(link|script)\b([^>]*)>/giu)) {
    const attrs = new Map<string, string>();
    for (const a of (tag[2] ?? '').matchAll(/([a-zA-Z-]+)\s*=\s*"([^"]*)"/gu)) attrs.set((a[1] as string).toLowerCase(), a[2] as string);
    const isScript = (tag[1] as string).toLowerCase() === 'script';
    const path = isScript ? attrs.get('src') : ['stylesheet', 'modulepreload'].includes((attrs.get('rel') ?? '').toLowerCase()) ? attrs.get('href') : undefined;
    if (path === undefined) continue;
    out.push({ path, integrity: attrs.get('integrity') ?? null });
  }
  return out;
}

/** `sha384-…` of these bytes, as a browser computes it for an `integrity` attribute. */
export const sha384Of = (bytes: Uint8Array): string => `sha384-${createHash('sha384').update(bytes).digest('base64')}`;

export interface IntegrityResult {
  /** Lines to print as they are. */
  lines: string[];
  failures: string[];
  /** Printed as `note: …`; never a failure. */
  notes: string[];
}

/** The body, up to `limit` bytes; null when it is longer (the rest is not downloaded). */
async function readLimited(res: Response, limit: number): Promise<Uint8Array | null> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
}

/** One GET; the bytes, or a fixed phrase saying why not. Never throws. */
async function get(url: string, limit: number, fetchFn: typeof fetch): Promise<{ bytes: Uint8Array } | { problem: string }> {
  let res: Response;
  try {
    res = await fetchFn(url, { redirect: 'manual', headers: { 'user-agent': 'hana-deploy-check', 'cache-control': 'no-cache', accept: '*/*' }, signal: AbortSignal.timeout(INTEGRITY_TIMEOUT_MS) });
  } catch {
    return { problem: 'unreachable' };
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => undefined);
    return { problem: res.status >= 300 && res.status < 400 ? `redirected (HTTP ${res.status})` : `HTTP ${res.status}` };
  }
  try {
    const bytes = await readLimited(res, limit);
    return bytes ? { bytes } : { problem: 'answer too large' };
  } catch {
    return { problem: 'the answer could not be read' };
  }
}

/** What a mismatch most likely is, and what it does: said once per failing file. */
export const MISMATCH_CAUSE =
  'Browsers refuse it (a script: that page stays empty; the stylesheet: the pages show unstyled). Likely cause: something between the build and the browser rewrote the file (a Cloudflare setting or a Worker in front that edits scripts or stylesheets: docs/operations.md "Measuring a sign-in in the browser"), or the page and the file come from different deploys (deploy the pages again)';

/**
 * Compares every script and stylesheet the auth pages name with the integrity value on its tag.
 *
 * `skipHead`: the run only looks at what is deployed (`--skip-head`, the rollback point before a deploy), which may be
 * a build from before D994 whose pages carry no values: then that is a note, not a failure. Otherwise pages without
 * values fail the run, as a page without a build id does.
 */
export async function checkPageIntegrity(authOrigin: string, fetchFn: typeof fetch = fetch, opts: { skipHead?: boolean } = {}): Promise<IntegrityResult> {
  const base = authOrigin.replace(/\/+$/u, '');
  const result: IntegrityResult = { lines: [], failures: [], notes: [] };
  const pages = await Promise.all(AUTH_PAGE_PATHS.map(async (page) => ({ page, got: await get(`${base}${page}`, PAGE_LIMIT, fetchFn) })));

  /** File path → its value and the pages naming it. */
  const wanted = new Map<string, { integrity: string; pages: string[] }>();
  const without: string[] = [];
  let read = 0;
  for (const { page, got } of pages) {
    if ('problem' in got) {
      result.failures.push(`auth integrity: ${page} could not be read (${got.problem})`);
      continue;
    }
    read += 1;
    const files = namedFiles(Buffer.from(got.bytes).toString('utf8'));
    if (files.every((f) => f.integrity === null)) {
      without.push(page);
      continue;
    }
    for (const f of files) {
      if (!ASSET_PATH.test(f.path)) {
        result.failures.push(`auth integrity: ${page} loads a script or stylesheet that is not one of the build's files under /assets`);
        continue;
      }
      if (f.integrity === null) {
        result.failures.push(`auth integrity: ${page} names ${f.path} with no integrity value`);
        continue;
      }
      if (!SHA384.test(f.integrity)) {
        result.failures.push(`auth integrity: ${page} names ${f.path} with something that is not a sha384 integrity value`);
        continue;
      }
      const seen = wanted.get(f.path);
      if (!seen) wanted.set(f.path, { integrity: f.integrity, pages: [page] });
      else if (seen.integrity !== f.integrity) result.failures.push(`auth integrity: ${page} and ${seen.pages[0]} name ${f.path} with different integrity values: the pages come from different builds`);
      else if (!seen.pages.includes(page)) seen.pages.push(page);
    }
  }
  if (without.length > 0) {
    const all = without.length === read;
    const what = all ? 'the auth pages carry no integrity values' : `no integrity values in ${without.join(', ')}`;
    if (all && opts.skipHead) result.notes.push(`${what}: deployed from a build before D994; nothing compared`);
    else result.failures.push(`auth integrity: ${what}: built before D994, or not by the web build`);
  }

  // A served page decides how many files it names: past the cap the run fails and fetches none of them.
  if (wanted.size > MAX_NAMED_FILES) {
    result.failures.push(`auth integrity: too many files named (${wanted.size}; at most ${MAX_NAMED_FILES}): the pages are not the web build's, none was fetched`);
    result.failures.sort();
    return result;
  }
  // Each named file once, a few at a time.
  const queue = [...wanted.entries()];
  let matched = 0;
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [path, want] = next;
      const got = await get(`${base}${path}`, FILE_LIMIT, fetchFn);
      const by = `named by ${want.pages.length > 3 ? `${want.pages.slice(0, 3).join(', ')} and ${want.pages.length - 3} more` : want.pages.join(', ')}`;
      if ('problem' in got) result.failures.push(`auth integrity: ${path} (${by}) could not be read (${got.problem}): a browser gets no such file`);
      else if (sha384Of(got.bytes) !== want.integrity) result.failures.push(`auth integrity: ${path} (${by}) is not the file its page names: the served bytes do not match the page's integrity value. ${MISMATCH_CAUSE}`);
      else matched += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(FILE_CONCURRENCY, queue.length) }, worker));
  result.failures.sort();
  if (wanted.size > 0 && matched === wanted.size && result.failures.length === 0) {
    result.lines.push(`  auth integrity  ${matched} scripts and stylesheets named by ${read} pages match their integrity values (${base})`);
  }
  return result;
}

/** What a refused vault script does, and the likely causes: said once. */
export const VAULT_MISMATCH_CAUSE =
  'Browsers refuse it: the vault does not start, so no sign-in or wallet works. Likely cause: something between the build and the browser rewrote the file (a Cloudflare setting or a Worker in front that edits scripts: docs/operations.md "Measuring a sign-in in the browser"), or the vault Worker was not deployed by its script (deploy the pages again)';

/**
 * The vault origin's module against the integrity value its page names it with (see the header).
 *
 * `skipHead`: a deployment from before the change serves the whole bundle at `/vault.js` (a build id, no pointer):
 * a note then, a failure otherwise. `pagePk`: a public test app's key; with one, that app's vault page is read too,
 * also over such older files, where a `503` page is a failure (a vault Worker of this build over files without a
 * pointer refuses every page).
 */
export async function checkVaultIntegrity(vaultOrigin: string, fetchFn: typeof fetch = fetch, opts: { skipHead?: boolean; pagePk?: string } = {}): Promise<IntegrityResult> {
  const base = vaultOrigin.replace(/\/+$/u, '');
  const result: IntegrityResult = { lines: [], failures: [], notes: [] };
  // A file longer than a pointer can be is not one (a bundle from before the change is about a megabyte).
  const got = await get(`${base}/vault.js`, FILE_LIMIT, fetchFn);
  if ('problem' in got) {
    result.failures.push(`vault integrity: /vault.js could not be read (${got.problem})`);
    return result;
  }
  const text = got.bytes.byteLength > VAULT_POINTER_LIMIT ? null : Buffer.from(got.bytes).toString('utf8');
  const ref = text === null ? null : parseVaultPointer(text);
  if (!ref) {
    const what = '/vault.js is not a pointer to a content-hashed module';
    if (opts.skipHead && parseVaultBanner(Buffer.from(got.bytes.subarray(0, 256)).toString('utf8'))) {
      result.notes.push(`${what}: deployed from a build before the vault's script was hash-named (D994); nothing compared`);
      // Old files under a new vault Worker: that Worker finds no pointer and answers every vault page 503. The files
      // alone look like an older deployment, so the page is asked for too (when there is a key to ask with).
      if (opts.pagePk !== undefined) {
        const html = await get(`${base}/vault?pk=${encodeURIComponent(opts.pagePk)}`, PAGE_LIMIT, fetchFn);
        if ('problem' in html && html.problem === 'HTTP 503') result.failures.push(`vault integrity: the vault page answers HTTP 503 over files from before the vault's script was hash-named (D994): the vault Worker is newer than its files, or the API cannot be reached; no vault starts (deploy the pages again by their script)`);
        else if ('problem' in html) result.notes.push(`the vault page was not read (${html.problem})`);
      }
    } else result.failures.push(`vault integrity: ${what}: built before the vault's script was hash-named (D994), or not by the web build`);
    return result;
  }
  const id = parseVaultBanner(text as string)?.id;
  const file = await get(`${base}${ref.path}`, FILE_LIMIT, fetchFn);
  if ('problem' in file) result.failures.push(`vault integrity: ${ref.path} (named by /vault.js) could not be read (${file.problem}): a browser gets no vault script`);
  else if (sha384Of(file.bytes) !== ref.integrity) result.failures.push(`vault integrity: ${ref.path} is not the file the vault page names: the served bytes do not match the integrity value. ${VAULT_MISMATCH_CAUSE}`);
  else if (parseVaultBanner(Buffer.from(file.bytes.subarray(0, 256)).toString('utf8'))?.id !== id) result.failures.push(`vault integrity: ${ref.path} does not start with the build id /vault.js names: not the web build's module`);

  let page = '';
  if (opts.pagePk === undefined) result.notes.push("the vault page's own tag was not read (the manifest names no public test app key, near.demoStampsPublishableKey): the vault Worker writes it from /vault.js, which was");
  else {
    const html = await get(`${base}/vault?pk=${encodeURIComponent(opts.pagePk)}`, PAGE_LIMIT, fetchFn);
    if ('problem' in html) {
      // 403: that app is unknown or suspended here, which says nothing about the build.
      if (html.problem === 'HTTP 403') result.notes.push("the vault page's own tag was not read: the manifest's test app (near.demoStampsPublishableKey) gets no vault page here (HTTP 403)");
      else result.failures.push(`vault integrity: the vault page could not be read (${html.problem}): if HTTP 503, the API and the vault Worker may be from different deploys (deploy both)`);
    } else {
      const scripts = namedFiles(Buffer.from(html.bytes).toString('utf8'));
      if (scripts.length !== 1 || scripts[0]!.path !== ref.path || scripts[0]!.integrity !== ref.integrity) result.failures.push(`vault integrity: the vault page does not name ${ref.path} with the integrity value /vault.js gives: the page and the pointer disagree (deploy the pages again)`);
      else page = '; a vault page names it with that value';
    }
  }
  if (result.failures.length === 0) result.lines.push(`  vault integrity  ${ref.path} matches the integrity value /vault.js names it with${page} (${base})`);
  return result;
}
