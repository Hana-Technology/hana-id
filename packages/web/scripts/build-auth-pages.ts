// Builds the auth-origin pages (/login, /login/email, /login/callback, /approve, /export, /share-email, /home, /home/callback,
// /email/unlock, /email/confirm) of every env whose manifest sets
// vaultOrigin and authOrigin, into packages/web/dist/pages/<env>/auth (docs/batch-b-spec.md "Packages"):
//
//   pnpm --filter @hana-id/web build:auth [env…]
//
// Each env gets its own bundles with that env's envs.generated.ts entry inlined as constants (`signer`, `relayer`,
// `ckdNetworkKey`, origins), so nothing is read at runtime. Output, per env, in `<env>/auth/`, which is the auth
// origin's whole static-assets root (apps/api wrangler.auth.jsonc; the vault origin's is `<env>/vault`, so neither
// origin can serve the other's files):
//   login.html, login/email.html, login/callback.html, approve.html, export.html   static HTML: a <meta> CSP, one stylesheet, one module,
//                                                               the module's chunks as modulepreload links (D979),
//                                                               the build id (`<meta name="hana-build">`, D384), and
//                                                               one inline script, the load watcher (D1118,
//                                                               src/auth/load-watch.ts), allowed by its SHA-256 alone
//   assets/*.js, assets/*.css                                   content-hashed bundles, served at /assets/…; no other
//                                                               inline script, and no inline style
//   assets/files/*.woff2, assets/files/OFL-*.txt                the brand's fonts the stylesheet names (D426, D765),
//                                                               content-hashed, and their licences beside them
//   _headers                                                    D994 (cut 8): Cloudflare's static assets read it (it
//                                                               is never served): the content-hashed files above may
//                                                               be kept by a browser for KEPT_SECONDS (one hour)
//                                                               without asking again
// Every page names its module, its stylesheet and its module's chunks with an `integrity` value (D994): a browser
// refuses a copy of one of them that is not this build's.
// The Worker (apps/api src/pages/host.ts) serves each page from `<path>.html` with that page's headers, which it builds
// itself. A rebuild replaces the whole `<env>/auth` root and nothing outside it.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND, FONT_FILES, LOCKUP, MARK_BRACKET, MARK_CARD, MARK_VIEWBOX } from '@hana-id/brand';
import { buildMeta } from '@hana-id/env/build-id';
import { localBuild } from '@hana-id/env/local-build';
import { build } from 'esbuild';
import type { HanaEnv } from '../src/hana-env.ts';
import { LOAD_FAILED_ID, LOAD_WATCH_ATTR, LOAD_WATCH_HASH, LOAD_WATCH_JS } from '../src/auth/load-watch.ts';
import { AUTH_PAGES, type AuthPage, authPageMetaCsp, authPagePreconnect } from '../src/auth/pages.ts';
import { ckdKeyProblem } from './ckd-key.ts';
import { hanaEnv, loadManifests } from './gen-envs.ts';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PAGES_DIST = join(webRoot, 'dist', 'pages');
/** The auth origin's root inside an env's directory (the vault's is `vault`). */
export const ORIGIN_DIR = 'auth';
/** Where the bundles go inside that root (and the URL path they are served under). */
export const ASSET_DIR = 'assets';
/** Where esbuild writes the files the stylesheet names (the brand's fonts), inside ASSET_DIR, with their licence. */
export const FILES_DIR = 'files';

/**
 * D994 (cut 8): the file Cloudflare's static assets take response headers from, at the assets root. It is read at
 * deploy and never served (a request for it is a 404), and its rules reach the files the Worker passes on from the
 * assets binding (apps/api src/pages/host.ts `staticAsset` keeps the binding's headers and adds its own).
 */
export const HEADERS_FILE = '_headers';
/**
 * How long a browser may keep a content-hashed file without asking again: ONE HOUR. The Tech Lead's choice on
 * 2026-12-09 ("go with B": a short life, not a year; "keep B" after the correction below). The one place the
 * lifetime is set. What the hour bounds: a wrong file that went out THROUGH THIS BUILD AND OUR OWN WORKER under a
 * hashed name (a hand-edited dist, a build fault) is gone from every browser within the hour after a clean redeploy.
 * What it does not bound: a file served by anyone else on the origin (a taken domain, a stolen deploy token that
 * also writes `_headers`): that party chose its lifetime, not this constant. ASSET_EPOCH is the lever for that.
 */
export const KEPT_SECONDS = 3_600;
/**
 * D994: the asset epoch, a whole number written at the top of every script and stylesheet esbuild emits (ASSET_BANNER),
 * so it is part of each one's content and of the hash in its name. RAISE IT BY ONE, rebuild and redeploy the pages to
 * give every script, chunk and stylesheet a new name and a new integrity value, with no source change: after someone
 * else served files on the auth origin (the playbooks `hana-origin-compromised`, `api-or-cloudflare-compromised`), a
 * browser may hold their copy of a file under the name this source builds to, for as long as their header said. The
 * clean pages' integrity values make a browser refuse such a copy (an empty or unstyled page, for that long; and in
 * Firefox and WebKit a chunk is not refused at all); new names make the clean pages ask for files no browser holds.
 * It does not reach what never asks the origin for a page: a kept HTML page and a service worker left on the origin.
 * The vault's one module (build-vault.ts) carries the same epoch and is renamed with the rest (2026-12-09). The fonts
 * keep their names (data, not script). Never lower it.
 */
export const ASSET_EPOCH = 1;
/** The line the build puts first in every script and stylesheet. */
export const assetBanner = (epoch: number): string => {
  if (!Number.isSafeInteger(epoch) || epoch < 1) throw new Error(`Invalid asset epoch: ${String(epoch)}`);
  return `/* hana-assets ${epoch} */`;
};
/**
 * The header for those files. No `immutable` (a browser may ask again sooner, a reload does). `must-revalidate`: past
 * the hour nothing is used without asking the origin again, not even when the origin can't be reached. No
 * `stale-while-revalidate` or `stale-if-error`, which would do exactly that. After the hour the browser asks with the
 * file's ETag and, for an unchanged file, gets a 304 and another hour.
 */
export const KEPT_CACHE = `public, max-age=${KEPT_SECONDS}, must-revalidate`;
/** The paths that get KEPT_CACHE: the bundles, the stylesheet and the fonts. Not the pages, not the licences. */
export const KEPT_PATHS: readonly string[] = Object.freeze([`/${ASSET_DIR}/*.js`, `/${ASSET_DIR}/*.css`, `/${ASSET_DIR}/${FILES_DIR}/*.woff2`]);
/** A file name esbuild ended with its content's hash (`[name]-[hash]`: eight characters of upper-case base32). */
export const HASHED_FILE = /-[A-Z2-7]{8}\.(?:js|css|woff2)$/u;

/** `_headers`' text: one rule per KEPT_PATHS entry, nothing else. */
export function assetHeaders(): string {
  return `${KEPT_PATHS.map((path) => `${path}\n  Cache-Control: ${KEPT_CACHE}`).join('\n')}\n`;
}

/** A file's Subresource Integrity value (`sha384-` and the digest of its bytes, base64). */
export function integrityOf(bytes: Uint8Array): string {
  return `sha384-${createHash('sha384').update(bytes).digest('base64')}`;
}

/** Every file under `dir`, as a path relative to it with `/` separators. */
function filesUnder(dir: string, prefix = ''): string[] {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? filesUnder(join(dir, f), `${prefix}${f}/`) : [`${prefix}${f}`]));
}

/**
 * Refuses to write the rules over anything they must not reach: every script, stylesheet and font under the assets
 * directory has to be a file this build's esbuild run wrote, named with its content's hash. A file that could change
 * under the same name would otherwise run in browsers for up to KEPT_SECONDS after a deploy replaced it.
 */
export function keptProblem(assetFiles: readonly string[], emitted: ReadonlySet<string>): string | null {
  for (const file of assetFiles) {
    if (!/\.(?:js|css|woff2)$/u.test(file)) continue;
    if (!HASHED_FILE.test(file)) return `${file} has no content hash in its name`;
    if (!emitted.has(file)) return `${file} was not written by this build`;
  }
  return null;
}

const ENTRIES: Record<AuthPage['name'], string> = {
  login: 'src/auth/entries/login.ts',
  email: 'src/auth/entries/email.ts',
  callback: 'src/auth/entries/callback.ts',
  approve: 'src/auth/entries/approve.ts',
  export: 'src/auth/entries/export.ts',
  share: 'src/auth/entries/share.ts',
  home: 'src/auth/entries/home.ts',
  'home-callback': 'src/auth/entries/home-callback.ts',
  unlock: 'src/auth/entries/unlock.ts',
  confirm: 'src/auth/entries/confirm.ts',
};

const escapeAttr = (s: string) => s.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');

const brandFile = (path: string): string => fileURLToPath(import.meta.resolve(`@hana-id/brand/${path}`));
/** One path: its data checked to be path data, and an optional translate-and-scale (the lockup's parts). */
const svgPath = (d: string, cls?: string, transform?: string): string => {
  if (!/^[MLHVCSQTAZmlhvcsqtaz0-9., -]+$/u.test(d)) throw new Error('Not an SVG path');
  if (transform !== undefined && !/^translate\([\d. -]+\) scale\([\d.]+\)$/u.test(transform)) throw new Error('Not a translate-and-scale transform');
  return `<path${cls ? ` class="${cls}"` : ''}${transform ? ` transform="${transform}"` : ''} d="${d}"></path>`;
};

/** The mark's two shapes (`@hana-id/brand`, logo/journear-mark.svg, D789): the teal card and the orange bracket. */
const markShapes = (): string => `${svgPath(MARK_CARD, 'card')}${svgPath(MARK_BRACKET, 'bracket')}`;

/**
 * The Journear mark as inline SVG (no image request): the card and the bracket take their colours from the stylesheet
 * (`.jp-mark .card` and `.bracket`: the brand teal and the stamp orange, in both schemes), the geometry from
 * `@hana-id/brand` (logo/journear-mark.svg). Decorative: the text beside it names the brand.
 */
const markSvg = (cls: string): string =>
  `<svg class="jp-mark ${cls}" viewBox="${MARK_VIEWBOX}" aria-hidden="true" focusable="false">${markShapes()}</svg>`;

/**
 * Journear Passport's footer badge in every popup (D765, the login modal pattern): the mark and "Secured by Journear
 * Passport", the brand's only appearance in a window a partner's app opened. Static markup outside `#app`, the same on
 * every page and for every app: it names the brand only, never the app (the app is named inside the page, in its own
 * neutral box), and a partner's name can't contain "Journear" (the API refuses it), so the two can't be mistaken for
 * each other (D426's "Hana bar", now the badge). No URL, nothing that runs.
 */
export const PASSPORT_BADGE = `<footer class="passport-badge">${markSvg('badge-mark')}<span>${BRAND.badge}</span></footer>`;

/**
 * Passport Home's header: the Journear lockup (`@hana-id/brand` LOCKUP, logo/journear-lockup.svg: the mark, the
 * outlined wordmark and the outlined "PASSPORT" in its proportions), inline, its colours from the stylesheet. Passport
 * Home is Journear's own page, so the brand leads it; the apps it lists sit inside the page in their own boxes. Static:
 * one label, no URL, nothing that runs.
 */
export const HOME_HEADER = [
  '<header class="home-top">',
  `<svg class="jp-lockup" viewBox="${LOCKUP.viewBox}" role="img" aria-label="${BRAND.product}" focusable="false">`,
  `<g transform="${LOCKUP.mark}">${markShapes()}</g>`,
  svgPath(LOCKUP.word.d, 'word', LOCKUP.word.transform),
  svgPath(LOCKUP.sub.d, 'sub', LOCKUP.sub.transform),
  '</svg>',
  '</header>',
].join('');

/** Pages that are a window of their own over a partner's app (the login modal pattern); Passport Home is a full page. */
const isPopup = (page: AuthPage): boolean => page.name !== 'home';

const NOSCRIPT = `${BRAND.product} needs JavaScript to continue.`;

/** The CSP hash source of a script's text: `'sha256-…'` of its UTF-8 bytes, base64 (as a browser computes it). */
export const scriptHashSource = (text: string): string => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/**
 * D1118: the load watcher's tag, first in <head> after the policy that allows it. Refused when its text hashes to
 * anything but LOAD_WATCH_HASH (the value both policies carry: a page whose script the policy blocks would have no
 * watcher at all), or when it could end its own element or open a comment.
 */
export function loadWatchTag(text: string = LOAD_WATCH_JS, hash: string = LOAD_WATCH_HASH): string {
  if (/<\/|<!--/u.test(text)) throw new Error('The load watcher must not contain "</" or "<!--"');
  if (scriptHashSource(text) !== hash) throw new Error(`The load watcher hashes to ${scriptHashSource(text)}, not ${hash}: update LOAD_WATCH_HASH (src/auth/load-watch.ts) and apps/api AUTH_SCRIPT_HASH`);
  return `<script>${text}</script>`;
}

/**
 * D1118: the place of the line the load watcher shows when the page's files failed twice (or storage refused the
 * mark): empty and hidden (`hidden` works with no stylesheet), beside `#app` so the page's own drawing never touches
 * it. The watcher writes the line and its button into it only then (LOAD_FAILED_TEXT): a healthy page's document has
 * no extra text or button (tests and assistive tools that read every button see only the page's own).
 */
export const LOAD_FAILED_HTML = `<div id="${LOAD_FAILED_ID}" class="load-failed" role="alert" hidden></div>`;

/**
 * One page's HTML: one inline script, the load watcher (D1118, allowed by its hash alone), no inline style, nothing
 * from another origin. `buildId` is the build id (D384), which
 * `deploy-check` reads from `{authOrigin}/login`; the bundles stay content-hashed by their code alone.
 *
 * `integrity` (D994): URL path → the file's `integrityOf` value, written on the tag that names it. A browser then
 * refuses a copy of the page's stylesheet, module or one of its module's chunks that isn't this build's (a file kept
 * from a bad deploy, or changed on the way): a refused module or chunk leaves the page empty instead of running it; a
 * refused stylesheet leaves the page unstyled, with its scripts running. The chunks are covered
 * through their `modulepreload` links, which therefore come BEFORE the module's tag: a browser that has started a
 * chunk's load from its link (with the value) uses that same load for the module's import. Not covered: the fonts the
 * stylesheet names (CSS has no integrity for them), and anything a page would import only later (`import()`: the
 * build refuses to produce one, `lateImportProblem`). The build passes a value for every file it names; a caller that
 * passes none (tests of the page's shape) gets tags without it.
 */
export function pageHtml(
  env: HanaEnv,
  page: AuthPage,
  script: string,
  stylesheet: string,
  buildId: string,
  preload: readonly string[] = [],
  integrity: Readonly<Record<string, string>> = {},
): string {
  const preconnect = authPagePreconnect(env, page.name);
  const sri = (url: string): string => {
    const value = integrity[url];
    if (value === undefined) return '';
    if (!/^sha384-[A-Za-z0-9+/]{64}$/u.test(value)) throw new Error(`Not an integrity value for ${url}`);
    return ` integrity="${value}"`;
  };
  return [
    '<!doctype html>',
    // No auto-translation (AUTH-4): a translator could reword a signing request, and would send an exported key to
    // its service.
    // `data-logos`: the build's logos switch, for the one rule of the stylesheet that depends on it (approval.css).
    `<html lang="en" translate="no"${env.logos === true && page.name === 'approve' ? ' data-logos' : ''}>`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="google" content="notranslate">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(authPageMetaCsp(env, page.name))}">`,
    // D1118: the load watcher, before every link and the module, so it is listening when any of them fails; after the
    // meta policy, which allows it by its hash.
    loadWatchTag(),
    '<meta name="referrer" content="no-referrer">',
    buildMeta(buildId),
    `<title>${escapeAttr(page.title)}</title>`,
    // D994 (cut 8): the connections this page's script uses at once, opened while the script loads. Origins from the
    // page's own connect-src only (pages.ts authPagePreconnect); `crossorigin`: its requests carry no credentials.
    ...preconnect.map((origin) => `<link rel="preconnect" href="${escapeAttr(origin)}" crossorigin>`),
    // D1118: `data-hana` (LOAD_WATCH_ATTR) marks the build's own tags: the load watcher acts only on their errors.
    `<link rel="stylesheet" href="${escapeAttr(stylesheet)}"${sri(stylesheet)} ${LOAD_WATCH_ATTR}>`,
    // D979: the module's own chunks, asked for at once instead of after the module is read (same origin, script-src
    // 'self'; content-hashed names, so a page always names the chunks of its own build). D994: before the module's
    // tag, each with its integrity value (above).
    ...preload.map((chunk) => `<link rel="modulepreload" href="${escapeAttr(chunk)}"${sri(chunk)} ${LOAD_WATCH_ATTR}>`),
    `<script type="module" src="${escapeAttr(script)}"${sri(script)} ${LOAD_WATCH_ATTR}></script>`,
    '</head>',
    isPopup(page)
      ? `<body class="popup"><div class="jp-modal popup-modal"><main id="app"><noscript>${NOSCRIPT}</noscript></main>${LOAD_FAILED_HTML}${PASSPORT_BADGE}</div></body>`
      : `<body class="home-page">${HOME_HEADER}<main id="app"><noscript>${NOSCRIPT}</noscript></main>${LOAD_FAILED_HTML}</body>`,
    '</html>',
    '',
  ].join('\n');
}

/**
 * D979: every chunk an entry's bundle imports statically, directly or through another chunk, in the order first met
 * (output paths as esbuild names them). Dynamic imports are left out: they load only when the page asks for them.
 */
export function staticChunks(outputs: Record<string, { imports: readonly { path: string; kind: string }[] }>, entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const out = queue.shift() as string;
    for (const i of outputs[out]?.imports ?? []) {
      if (i.kind !== 'import-statement' || !i.path.endsWith('.js') || seen.has(i.path) || i.path === entry) continue;
      seen.add(i.path);
      queue.push(i.path);
    }
  }
  return [...seen];
}

/** The licence files of the brand's fonts esbuild emitted (by the source file each output came from). */
function fontLicences(outputs: Record<string, { inputs: Record<string, unknown> }>): string[] {
  const licences = new Set<string>();
  for (const meta of Object.values(outputs))
    for (const input of Object.keys(meta.inputs)) {
      const font = FONT_FILES.find((f) => input.endsWith(`/fonts/${f.file}`));
      if (font) licences.add(font.licence);
    }
  return [...licences].sort();
}

/**
 * D994: nothing may be imported later than the page's own load, because no tag would carry its integrity value. Two
 * checks, since esbuild reports only one of the two forms: an `import('./file')` it bundled is in its metafile as a
 * `dynamic-import`; an `import(someVariable)` is in no list and raises no warning (checked against esbuild 0.28.2), it
 * is simply left in the output, so every emitted script's text is searched for `import(` as well. That search is
 * blunt on purpose: the same characters inside a string refuse the build too, which is seen at once and fixed by
 * rewording. Returns what to say, or null. The message names the source files the output was built from (the
 * metafile's `inputs`; the first LATE_IMPORT_INPUTS of them), which is where to look.
 */
export function lateImportProblem(
  outputs: Record<string, { imports: readonly { path: string; kind: string }[]; inputs?: Record<string, unknown> }>,
  textOf: (output: string) => string,
): string | null {
  for (const [out, meta] of Object.entries(outputs)) {
    const inputs = Object.keys(meta.inputs ?? {});
    const from = inputs.length === 0 ? '' : ` (built from ${inputs.slice(0, LATE_IMPORT_INPUTS).join(', ')}${inputs.length > LATE_IMPORT_INPUTS ? ` and ${inputs.length - LATE_IMPORT_INPUTS} more` : ''})`;
    const late = meta.imports.find((i) => i.kind === 'dynamic-import');
    if (late) return `${out}${from} imports ${late.path} with import(), which no integrity value would cover`;
    if (out.endsWith('.js') && /\bimport\s*\(/u.test(textOf(out))) return `${out}${from} has an import() esbuild did not bundle, which no integrity value would cover`;
  }
  return null;
}
/** How many of an output's source files `lateImportProblem` names. */
export const LATE_IMPORT_INPUTS = 12;

/** esbuild's warnings as one refusal: the build does not go on past something esbuild flagged. Null when there are none. */
export function warningProblem(warnings: readonly { text: string; location?: { file: string; line: number } | null }[]): string | null {
  if (warnings.length === 0) return null;
  return `esbuild warned (${warnings.length}): ${warnings.map((w) => `${w.text}${w.location ? ` (${w.location.file}:${w.location.line})` : ''}`).join('; ')}`;
}

export interface BuiltEnv {
  env: string;
  /** The auth origin's assets root, `<outRoot>/<env>/auth`. */
  dir: string;
  /** Page name → its script and stylesheet URL paths, and the chunks its page preloads (D979). */
  pages: Record<AuthPage['name'], { file: string; script: string; stylesheet: string; preload: string[] }>;
  /** The build id in every page's `<meta name="hana-build">`. */
  buildId: string;
  /** The asset epoch the scripts and stylesheet were built with (ASSET_EPOCH). */
  epoch: number;
}

/**
 * Builds one env's pages into `<outRoot>/<env.name>/auth`, stamped with `buildId` (default: this checkout's). `epoch`
 * is ASSET_EPOCH except in the test that shows what raising it does.
 */
export async function buildAuthPages(env: HanaEnv, outRoot: string = PAGES_DIST, buildId: string = localBuild().id, epoch: number = ASSET_EPOCH): Promise<BuiltEnv> {
  // Before anything is deleted: an id that isn't one never reaches the HTML.
  buildMeta(buildId);
  const banner = assetBanner(epoch);
  const problem = ckdKeyProblem(env);
  if (problem) throw new Error(`Can't build the Hana pages: ${problem}`);
  // The name becomes a path that is deleted recursively: only the manifest names' charset (packages/env manifestPath).
  if (!/^[a-z0-9-]+$/u.test(env.name)) throw new Error(`Invalid environment name: ${env.name}`);
  const dir = join(outRoot, env.name, ORIGIN_DIR);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  const result = await build({
    absWorkingDir: webRoot,
    entryPoints: { ...ENTRIES, auth: 'src/auth/auth.css' },
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    outdir: join(dir, ASSET_DIR),
    entryNames: '[name]-[hash]',
    chunkNames: 'chunks/[name]-[hash]',
    assetNames: `${FILES_DIR}/[name]-[hash]`,
    // Assets are never inlined as data: URIs into scripts or styles (img-src allows data:, nothing else does): the
    // brand's fonts (src/auth/fonts.css) are files on this origin, loaded under font-src 'self'.
    loader: { '.css': 'css', '.woff2': 'file' },
    define: { __HANA_ENV__: JSON.stringify(env), global: 'globalThis' },
    // D994: the asset epoch, in every script's and stylesheet's content and so in its name and integrity value.
    banner: { js: banner, css: banner },
    metafile: true,
    write: true,
    // Nothing is printed by esbuild itself; its warnings are returned, and refuse the build just below.
    logLevel: 'silent',
  });
  const warned = warningProblem(result.warnings);
  if (warned) throw new Error(`Can't build the Hana pages: ${warned}`);
  const url = (out: string) => `/${relative(dir, join(webRoot, out)).split('\\').join('/')}`;
  const byEntry = new Map<string, string>();
  const outputOf = new Map<string, string>();
  for (const [out, meta] of Object.entries(result.metafile.outputs)) {
    if (!meta.entryPoint) continue;
    byEntry.set(meta.entryPoint, url(out));
    outputOf.set(meta.entryPoint, out);
  }
  const stylesheet = byEntry.get('src/auth/auth.css');
  if (!stylesheet) throw new Error('esbuild produced no stylesheet');
  // The fonts' licences (SIL OFL 1.1) beside them, as the licence asks of a copy: one per family shipped.
  mkdirSync(join(dir, ASSET_DIR, FILES_DIR), { recursive: true });
  for (const licence of fontLicences(result.metafile.outputs)) copyFileSync(brandFile(`fonts/${licence}`), join(dir, ASSET_DIR, FILES_DIR, licence));

  // D994 (cut 8): the content-hashed files may be kept by browsers; checked before the rules are written.
  const emitted = new Set(Object.keys(result.metafile.outputs).map((out) => relative(join(dir, ASSET_DIR), join(webRoot, out)).split('\\').join('/')));
  const unsafe = keptProblem(filesUnder(join(dir, ASSET_DIR)), emitted);
  if (unsafe) throw new Error(`Can't write ${HEADERS_FILE}: ${unsafe}`);
  writeFileSync(join(dir, HEADERS_FILE), assetHeaders());
  // D994: nothing is imported later than the page's own load: every chunk a page runs is one its HTML names with an
  // integrity value.
  const late = lateImportProblem(result.metafile.outputs, (out) => readFileSync(join(webRoot, out), 'utf8'));
  if (late) throw new Error(`Can't build the Hana pages: ${late}`);
  const integrityFor = (urls: readonly string[]): Record<string, string> => Object.fromEntries(urls.map((u) => [u, integrityOf(readFileSync(join(dir, u.slice(1))))]));

  const pages = {} as BuiltEnv['pages'];
  for (const page of AUTH_PAGES) {
    const script = byEntry.get(ENTRIES[page.name]);
    if (!script) throw new Error(`esbuild produced no bundle for ${page.name}`);
    const preload = staticChunks(result.metafile.outputs, outputOf.get(ENTRIES[page.name]) as string).map(url);
    mkdirSync(dirname(join(dir, page.file)), { recursive: true });
    writeFileSync(join(dir, page.file), pageHtml(env, page, script, stylesheet, buildId, preload, integrityFor([script, stylesheet, ...preload])));
    pages[page.name] = { file: page.file, script, stylesheet, preload };
  }
  return { env: env.name, dir, pages, buildId, epoch };
}

/** Every env with both Hana origins, or the named ones (an unknown name, or one without origins, fails). */
export function selectEnvs(names: readonly string[]): HanaEnv[] {
  const all = loadManifests()
    .map(hanaEnv)
    .filter((e): e is HanaEnv => e !== null);
  if (names.length === 0) return all;
  return names.map((n) => {
    const e = all.find((x) => x.name === n);
    if (!e) throw new Error(`envs/${n}.json does not exist or does not set vaultOrigin and authOrigin`);
    return e;
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const envs = selectEnvs(process.argv.slice(2));
  const buildId = localBuild().id;
  for (const env of envs) {
    const built = await buildAuthPages(env, PAGES_DIST, buildId);
    console.log(`built ${relative(process.cwd(), built.dir)} (${Object.keys(built.pages).join(', ')}; build ${built.buildId})`);
  }
  if (envs.length === 0) console.log('no env sets vaultOrigin and authOrigin: nothing to build');
}
