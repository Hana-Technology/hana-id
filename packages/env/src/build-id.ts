// The build id (D384, D406): which commit each deployed piece of an env was built from, so `deploy-check <env>`
// (scripts/lib/deploy-check.ts) can tell after a deploy whether every Worker of the env and the page bundles they serve
// all run the same code. On 2026-11-05 sandbox-dev's page Workers served a stale vault build that the new API refused
// (400 on every wallet record), and nothing showed it.
//
// The id is the commit's first 12 hex characters, with `-dirty` when the working tree had uncommitted changes (tracked
// or untracked; ignored files aside), e.g. `0485faa1c2d3` or `0485faa1c2d3-dirty`. It is public: it names a commit of
// a private repository and nothing else (no build time, so a rebuild of one commit is byte-identical, and no path,
// user or host). Where it lives:
// - the Workers (the API, both page Workers, the email issuer, the console, console-auth, files, admin and watchdog
//   Workers): the plain-text var HANA_BUILD (BUILD_VAR), set only at deploy time by each app's `deploy` script, which
//   runs the one shared wrapper ./stamped-deploy.ts (`wrangler deploy --var HANA_BUILD:<id>`, ./local-build.ts), never
//   by `gen`, so a raw `wrangler deploy` leaves it unset and the check reports that Worker as unstamped instead of
//   trusting a stale value;
// - the page bundles, at build time: the vault's module and the pointer to it at `/vault.js` (`vaultPointer`, below)
//   both start with VAULT_BANNER, each auth page's HTML and the
//   console SPA's `index.html` carry `<meta name="hana-build">` (packages/web scripts, apps/console/scripts/
//   build-stamp.ts), so the check confirms the assets themselves, not only the Worker script that serves them (the
//   stale part on 2026-11-05).
// Read from: the API's `GET /v1/health` and the issuer's `GET /v1/email/health` (`build`); `GET /.well-known/hana-build`
// (BUILD_PATH) on each page Worker, the console, console-auth and the files Worker; `{vaultOrigin}/vault.js`,
// `{authOrigin}/login` and `{console.origin}/`. The admin Worker (behind Cloudflare Access) and the watchdog (on its own
// Cloudflare account, every route behind its bearer token) serve it nowhere: `deploy-check` reads their var from the
// deployed version's metadata with wrangler (D406).
//
// No Node import here: the Workers and the page builds share these constants; ./local-build.ts reads git.

/** A build id: 12 lowercase hex characters of the commit, then `-dirty` for a tree with uncommitted changes. */
export const BUILD_ID_RE = /^[0-9a-f]{12}(?:-dirty)?$/u;
/** Characters of the commit hash in a build id. */
export const BUILD_COMMIT_CHARS = 12;
/** The Worker var holding the build id (absent: deployed without the `deploy` script). */
export const BUILD_VAR = 'HANA_BUILD';
/** The build endpoint of each page Worker, the console, console-auth and the files Worker: `{"build": "<id>" | null}`. */
export const BUILD_PATH = '/.well-known/hana-build';
/** The email issuer's health endpoint, under its `emailIssuer.url`. */
export const ISSUER_HEALTH_PATH = '/v1/email/health';
/** The `<meta name>` of the build id in each auth page and the console SPA's index.html. */
export const BUILD_META_NAME = 'hana-build';

export interface BuildId {
  /** The whole id, as stamped. */
  id: string;
  /** The commit's first BUILD_COMMIT_CHARS hex characters. */
  commit: string;
  /** Built from a tree with uncommitted changes: not exactly any commit. */
  dirty: boolean;
}

/** The id for a commit (its full or abbreviated hash, at least 12 hex characters) and the tree's state. */
export function formatBuildId(commit: string, dirty: boolean): string {
  if (!/^[0-9a-f]{12,64}$/u.test(commit)) throw new Error('A commit hash is 12 to 64 lowercase hex characters');
  return `${commit.slice(0, BUILD_COMMIT_CHARS)}${dirty ? '-dirty' : ''}`;
}

/** A well-formed build id, parsed; anything else (absent, empty, another shape) is null. */
export function parseBuildId(value: unknown): BuildId | null {
  if (typeof value !== 'string' || !BUILD_ID_RE.test(value)) return null;
  return { id: value, commit: value.slice(0, BUILD_COMMIT_CHARS), dirty: value.endsWith('-dirty') };
}

/** The id a Worker reports for its HANA_BUILD var: the var when it is a build id, else null (unstamped or malformed). */
export function deployedBuild(value: unknown): string | null {
  return typeof value === 'string' && BUILD_ID_RE.test(value) ? value : null;
}

/** BUILD_PATH's body: `{"build": <id> | null}` and a newline. */
export function buildBody(value: unknown): string {
  return `${JSON.stringify({ build: deployedBuild(value) })}\n`;
}

/** Throws unless `id` is a build id: it is written into a JS comment and an HTML attribute, so nothing else may reach them. */
export function assertBuildId(id: string): string {
  if (!BUILD_ID_RE.test(id)) throw new Error('Not a build id (12 hex characters, optionally -dirty)');
  return id;
}

/**
 * The first line of the vault's module and of the pointer at `/vault.js` (below): kept by minification, read by
 * `parseVaultBanner`.
 */
export function vaultBanner(id: string): string {
  return `/* hana-build ${assertBuildId(id)} */`;
}

/** The build id from the start of a vault bundle or of the pointer at `/vault.js`, or null when it has no well-formed banner. */
export function parseVaultBanner(js: string): BuildId | null {
  const m = /^\/\* hana-build ([^\s*]{1,64}) \*\//u.exec(js);
  return m ? parseBuildId(m[1]) : null;
}

/**
 * D994 (2026-12-09, the vault's kept script): the path the vault build gives its one module, named by its content's
 * hash (esbuild `[name]-[hash]`: eight characters of upper-case base32), under the vault origin's `/assets/`.
 */
export const VAULT_SCRIPT_RE = /^\/assets\/vault-[A-Z2-7]{8}\.js$/u;
/** A Subresource Integrity value as the builds write it: `sha384-` and 64 base64 characters. */
export const SHA384_INTEGRITY_RE = /^sha384-[A-Za-z0-9+/]{64}$/u;

/** Where the vault's module is and what its bytes hash to: what the vault page's tag says. */
export interface VaultScriptRef {
  /** The module's URL path on vaultOrigin (VAULT_SCRIPT_RE). */
  path: string;
  /** `sha384-…` of the module's bytes (SHA384_INTEGRITY_RE). */
  integrity: string;
}

/**
 * `{vaultOrigin}/vault.js` since D994's vault change: no longer the bundle, a pointer to it. Two comment lines and
 * nothing that runs: the build id (VAULT_BANNER, so `parseVaultBanner` and every reader of the build id at this
 * address read what they always read), then the hashed module's path and integrity value. Never kept by a browser
 * (no rule names it), so it always says what this deploy serves. Read by the vault origin's Worker (it writes the
 * page's `<script>` tag from it) and by `deploy-check`. Both values are checked: only a path and a value of the
 * builds' own shapes reach a comment or, later, an HTML attribute.
 */
export function vaultPointer(id: string, ref: VaultScriptRef): string {
  if (!VAULT_SCRIPT_RE.test(ref.path)) throw new Error('Not a vault script path (/assets/vault-<hash>.js)');
  if (!SHA384_INTEGRITY_RE.test(ref.integrity)) throw new Error('Not a sha384 integrity value');
  return `${vaultBanner(id)}\n/* hana-vault-script ${ref.path} ${ref.integrity} */\n`;
}

/** The most of `/vault.js` a reader needs: a pointer is about 170 bytes. */
export const VAULT_POINTER_LIMIT = 512;

/**
 * The module a pointer names, or null for anything that is not exactly a pointer: a build-id line, then the one
 * `hana-vault-script` line, then nothing (a bundle from before the change, or any other file, is null).
 */
export function parseVaultPointer(text: string): VaultScriptRef | null {
  const m = /^\/\* hana-build ([^\s*]{1,64}) \*\/\n\/\* hana-vault-script (\S{1,64}) (\S{1,80}) \*\/\n?$/u.exec(text);
  if (!m) return null;
  const [, id, path, integrity] = m as unknown as [string, string, string, string];
  return BUILD_ID_RE.test(id) && VAULT_SCRIPT_RE.test(path) && SHA384_INTEGRITY_RE.test(integrity) ? { path, integrity } : null;
}

/** The `<meta>` element of the auth pages and the console SPA. */
export function buildMeta(id: string): string {
  return `<meta name="${BUILD_META_NAME}" content="${assertBuildId(id)}">`;
}

/** The build id from an auth page's or the console SPA's HTML (its one `<meta name="hana-build">`), or null when absent, repeated or malformed. */
export function parseBuildMeta(html: string): BuildId | null {
  const all = [...html.matchAll(/<meta name="hana-build" content="([^"]{0,64})">/gu)];
  return all.length === 1 ? parseBuildId(all[0]![1]) : null;
}
