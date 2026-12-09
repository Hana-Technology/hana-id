// The build id this Worker was deployed with (D384): the HANA_BUILD var that `pnpm --filter @hana-id/api run deploy`
// and `deploy:pages` set from git (the shared wrapper packages/env/src/stamped-deploy.ts, D406), e.g. `0485faa1c2d3`
// or `0485faa1c2d3-dirty`. A Worker deployed any other way (a raw `wrangler deploy`, `wrangler dev`) has none and
// reports null, which `deploy-check` flags.
// The format and paths are @hana-id/env/build-id's (test/build-id.test.ts keeps them equal; the Workers don't import
// it, as @hana-id/env is a dev dependency here).

/** A build id: 12 hex characters of the commit, `-dirty` for a tree with uncommitted changes. */
export const BUILD_ID_RE = /^[0-9a-f]{12}(?:-dirty)?$/u;

/** Each page Worker's build endpoint (`{"build": <id> | null}`). */
export const BUILD_PATH = '/.well-known/hana-build';

/** The deployed build id, or null when the var is absent or isn't one. */
export function deployedBuild(value: string | undefined): string | null {
  return value !== undefined && BUILD_ID_RE.test(value) ? value : null;
}

// D994's vault change (2026-12-09): the pointer the vault build leaves at `/vault.js`, as @hana-id/env/build-id
// `vaultPointer` writes it (scripts/test/build-id.test.ts keeps the two readers equal): the build-id line, then
// `/* hana-vault-script <path> <integrity> */`, nothing else.

/** The vault module's path: named by its content's hash, under `/assets/`. */
export const VAULT_SCRIPT_RE = /^\/assets\/vault-[A-Z2-7]{8}\.js$/u;
/** A Subresource Integrity value as the builds write it. */
export const SHA384_INTEGRITY_RE = /^sha384-[A-Za-z0-9+/]{64}$/u;
/** The most of `/vault.js` that can be a pointer (one is about 170 bytes). */
export const VAULT_POINTER_LIMIT = 512;

export interface VaultScriptRef {
  /** The module's URL path on vaultOrigin (VAULT_SCRIPT_RE). */
  path: string;
  /** `sha384-…` of the module's bytes (SHA384_INTEGRITY_RE). */
  integrity: string;
}

/** The module a pointer names, or null for anything that is not exactly a pointer. */
export function parseVaultPointer(text: string): VaultScriptRef | null {
  const m = /^\/\* hana-build ([^\s*]{1,64}) \*\/\n\/\* hana-vault-script (\S{1,64}) (\S{1,80}) \*\/\n?$/u.exec(text);
  if (!m) return null;
  const [, id, path, integrity] = m as unknown as [string, string, string, string];
  return BUILD_ID_RE.test(id) && VAULT_SCRIPT_RE.test(path) && SHA384_INTEGRITY_RE.test(integrity) ? { path, integrity } : null;
}
