// deploy-check.ts's body (D384, D406): after a deploy, does every deployed piece of an env run the same code, this
// checkout's? On 2026-11-05 sandbox-dev's page Workers served a vault bundle from an older build than the API (every
// wallet record 400), and a D1 migration was applied from a checkout older than the code deployed; nothing showed
// either. Each piece carries a build id (@hana-id/env/build-id: the commit's first 12 hex characters, `-dirty` for a
// tree with uncommitted changes), stamped by the shared deploy wrapper and the page builds. Each piece belongs to a
// group (`--only` / `--skip` name groups), read only when the env's manifest has it:
//
//   api           api                 GET {apiUrl}/v1/health                              `build`
//   pages         vault worker        GET {vaultOrigin}/.well-known/hana-build            `build`
//                 vault bundle        GET {vaultOrigin}/vault.js                          first line `/* hana-build <id> */`
//                                     (the build's pointer to the vault's content-hashed module, D994)
//                 vault integrity     GET {vaultOrigin}/vault.js, then the module it names: the served bytes' sha384
//                                     against the pointer's value, and the module's own build id; with a public
//                                     test app key in the manifest (near.demoStampsPublishableKey), that app's vault
//                                     page too: its one script tag must be the pointer's (lib/deploy-check-integrity.ts)
//                 auth worker         GET {authOrigin}/.well-known/hana-build             `build`
//                 auth pages          GET {authOrigin}/login                              `<meta name="hana-build">`
//                 auth integrity      GET every auth page, then each script and stylesheet it names (about 40 GETs):
//                                     the served bytes' sha384 against the `integrity` value on the page's tag
//                                     (lib/deploy-check-integrity.ts, D994). It reads no build id: it catches a file
//                                     rewritten between the build and the browser, which would leave sign-in pages
//                                     empty or unstyled with every build id still agreeing
//   issuer        email issuer        GET {emailIssuer.url}/v1/email/health               `build`
//   console       console worker      GET {console.origin}/.well-known/hana-build         `build`
//                 console spa         GET {console.origin}/                               `<meta name="hana-build">`
//   console-auth  console-auth worker GET {console.authOrigin}/.well-known/hana-build     `build`
//   files         files worker        GET {files.origin}/.well-known/hana-build           `build`
//   admin         admin worker        wrangler: the deployed version's HANA_BUILD var     (behind Cloudflare Access; on
//                                     cloudflare.accountId when the manifest names it)
//   watchdog      watchdog worker     wrangler, on watchdog.cloudflare.accountId          (only with --only watchdog)
//   evm           EVM sponsorship     JSON-RPC to evm.sponsor's RPCs (lib/deploy-check-evm.ts, D849): the chain, the
//                                     delegate's code hash against the artifact and core's pin, the relayer's balance,
//                                     the allowlisted targets' code; and, through wrangler (names only), that the API
//                                     Worker has each chain's EVM_SPONSOR_RPC_<chainId> secret. Only when the manifest
//                                     has evm.sponsor
//   near-reviewed reviewed NEAR calls JSON-RPC to the manifest's `rpc` and `rpcFallback` (lib/reviewed-near-check.ts,
//                                     D885): every contract core's REVIEWED_NEAR_DEPLOYS records for the env is still
//                                     locked, runs the recorded code and no global contract, both endpoints agreeing.
//                                     Only when core records the env, and only with `--only near-reviewed` (it reads a
//                                     chain, not a build: the go-live gate and the runbook run it, as check-reviewed-near)
//   reviewed-programs Sodax's programs JSON-RPC to two public providers per network (lib/reviewed-programs-check.ts):
//                                     every program in lib/reviewed-programs-record.ts still runs the recorded code
//                                     under the recorded owner, both providers agreeing (Sonic and Base: the EIP-1967
//                                     implementation, code hashes, the owning Safe; Stellar: the Wasm hash and Admin).
//                                     The Safe's nonce and the Stellar instance's last-change ledger print a NOTICE
//                                     when they move (D1140), never a failure; so does a change in a trusted
//                                     partner's record (every Sodax record): a "Note (trusted partner)" and a
//                                     warning, never a failure. Mainnet reads, the same for every env;
//                                     only with `--only reviewed-programs`
//
// The admin's origin is behind Cloudflare Access, which this script can't (and mustn't) pass, and the watchdog serves
// nothing without its bearer token; neither gets a public route (D406). For both, wrangler reads the deployed version's
// metadata (read-only: `wrangler deployments status --json`, then `wrangler versions view <id> --json`), whose
// plain-text vars include HANA_BUILD; only that var is read, and nothing else wrangler prints is shown. The watchdog is
// on its own Cloudflare account with its own login (D86), so a default run (the API's login) doesn't read it: run
// `deploy-check <env> --only watchdog` logged in to that account.
//
// A piece that can't be read, isn't stamped (deployed without the scripts, or before D384/D406), names another commit
// than the others or than HEAD fails the run (exit 1). A piece deployed from a dirty tree is a warning (`--strict`:
// a failure); so is a dirty checkout here. `--d1` also asks wrangler which of this checkout's D1 migrations the
// env's databases lack (`wrangler d1 migrations list <db> --remote`: it reads `d1_migrations`, and creates that
// table only if missing, which it never is on a migrated database), for the D1 of each group checked that has one:
// the API's, the issuer's, the console's and the watchdog's.
//
// Every wrangler read on the API's account (the admin's version, `--d1`'s lists of the API, issuer and console D1s, the
// org read, the API's secret names, the Hyperdrive read) runs with CLOUDFLARE_ACCOUNT_ID set to the manifest's
// `cloudflare.accountId` when it names one (lib/cloudflare-account.ts): a login that sees several accounts otherwise
// answers "Available accounts are…" (2026-12-09). A CLOUDFLARE_ACCOUNT_ID in the shell naming another account is
// refused before anything is read. The watchdog's reads (its version, its D1 list) name `watchdog.cloudflare.accountId`
// the same way, checked against the shell only when the watchdog is read (`--only watchdog`).
//
// It holds no secret and prints only public values: URLs and Worker names from the manifest, HTTP statuses, build ids
// that parse, and the last lines of a failed wrangler run's own error output (nothing else from an answer is printed).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Manifest, ckdSourceOperatorProblems, emailIssuerUrl, loadEnv, nearOperatorProblems, operatorConflictProblems, repoRoot } from '@hana-id/env';
import { BUILD_PATH, BUILD_VAR, type BuildId, ISSUER_HEALTH_PATH, parseBuildId, parseBuildMeta, parseVaultBanner } from '@hana-id/env/build-id';
import { type LocalBuild, localBuild } from '@hana-id/env/local-build';
import { SPONSOR_DELEGATES } from '@hana-id/core/evm-sponsor';
import { CliError, parseCli } from './cli.ts';
import { mainAccountEnv, watchdogAccountEnv } from './cloudflare-account.ts';
import { type PinnedDelegatesWithHash, checkEvmSponsor } from './deploy-check-evm.ts';
import { type IntegrityResult, checkPageIntegrity, checkVaultIntegrity } from './deploy-check-integrity.ts';
import { checkReviewedNear } from './reviewed-near-check.ts';
import { type LastPassStore, checkReviewedPrograms, fileLastPassStore, noticeLines, outageLimit, trustedNoteLines, unavailableSummary } from './reviewed-programs-check.ts';
import { REVIEWED_PROGRAM_RECORD, type ReviewedProgramRecord } from './reviewed-programs-record.ts';
import { REVIEWED_NEAR_DEPLOYS } from '@hana-id/core';
import { wranglerChildEnv } from '@hana-id/env/wrangler-env';

export const DEPLOY_CHECK_USAGE = `Usage: deploy-check.ts <env> [--only <groups>] [--skip <groups>] [--d1] [--skip-head] [--strict]
  After a deploy: reads the build id of every deployed piece of envs/<env>.json and checks they all name one commit,
  this checkout's HEAD. Exits 1 when a piece can't be read, isn't stamped, or names another commit. Groups (each read
  only when the manifest has it): api, pages (the vault and auth Workers and bundles, and that the vault's script and
  every script and stylesheet the auth pages name match the integrity values they are named with), issuer, console (Worker and
  SPA), console-auth, files, admin (through wrangler: the API's Cloudflare login), watchdog (through wrangler on its
  own account: read only when --only names it, logged in to that account), evm (only with the manifest's evm.sponsor:
  each chain's RPC, the delegate's code against its artifact and core's pin, the relayer's balance, the targets' code),
  near-reviewed (only when core records reviewed NEAR contracts for the env, and only when --only names it: on both
  NEAR endpoints, each is locked, runs the recorded code and no global contract), reviewed-programs (only when --only
  names it: Sodax's mainnet programs on two public providers per network, the recorded code and owners).
  --only <g,…> read only these groups (comma-separated or repeated)
  --skip <g,…> read every group but these
  --d1         also list the D1 migrations of this checkout that the env's databases lack (the API's, the issuer's,
               the console's, the watchdog's, for the groups read), with \`wrangler d1 migrations list <db> --remote\`
               (read-only); any is a failure. Needs each app's wrangler.jsonc generated for <env>.
  --skip-head  compare the pieces with each other only, not with this checkout (the pages group's integrity reads
               still fail a build from before D994: check one from a checkout at its commit, D1012)
  --strict     a piece deployed from a tree with uncommitted changes (…-dirty) fails instead of warning
  --usage-binding  only this: the USAGE_DB Hyperdrive id in apps/api/wrangler.jsonc (generated for <env>) names the
               manifest's usage.writerHyperdrive config, read with \`wrangler hyperdrive get <id>\` (read-only; D924,
               untried against Cloudflare)`;

export const CHECK_TIMEOUT_MS = 10_000;
/** The most read of a JSON or HTML answer; the vault bundle is read only as far as its first line. */
export const BODY_LIMIT = 16_384;
export const BANNER_LIMIT = 256;

/** What `--only` and `--skip` name, in the order the pieces are read and printed. */
export const GROUPS = ['api', 'pages', 'issuer', 'console', 'console-auth', 'files', 'admin', 'watchdog', 'evm', 'near-reviewed', 'reviewed-programs'] as const;
export type Group = (typeof GROUPS)[number];
/**
 * Read only when `--only` names them: the watchdog's Cloudflare account has its own login (D86); the reviewed NEAR
 * contracts and Sodax's programs are chain reads, not a build.
 */
export const OPT_IN_GROUPS: readonly Group[] = ['watchdog', 'near-reviewed', 'reviewed-programs'];

export type TargetKind = 'json' | 'vault-js' | 'html-meta' | 'wrangler';

export interface WranglerSource {
  /** The Worker's name (manifest). */
  worker: string;
  /** The app whose installed wrangler runs (`apps/<app>`). */
  app: string;
  /**
   * The Cloudflare account to ask (CLOUDFLARE_ACCOUNT_ID): the watchdog's own, or for the admin the manifest's
   * `cloudflare.accountId`; null when the manifest names none (then the login's own, which must be the API's account).
   */
  accountId: string | null;
  /** Which login the operator needs, for a failure message. */
  login: string;
}

export interface Target {
  name: string;
  group: Group;
  /** Where the id is read: a URL, or `wrangler: <worker>` for a version's metadata. */
  url: string;
  kind: TargetKind;
  /** kind `wrangler` only. */
  wrangler?: WranglerSource;
}

/** Every piece the env's manifest has, in GROUPS order (the watchdog included; `selectGroups` decides what is read). */
export function checkTargets(m: Manifest): Target[] {
  const at = (base: string, path: string) => `${base.replace(/\/+$/u, '')}${path}`;
  const out: Target[] = [{ name: 'api', group: 'api', url: at(m.apiUrl, '/v1/health'), kind: 'json' }];
  if (m.vaultOrigin && m.authOrigin) {
    out.push(
      { name: 'vault worker', group: 'pages', url: at(m.vaultOrigin, BUILD_PATH), kind: 'json' },
      { name: 'vault bundle', group: 'pages', url: at(m.vaultOrigin, '/vault.js'), kind: 'vault-js' },
      { name: 'auth worker', group: 'pages', url: at(m.authOrigin, BUILD_PATH), kind: 'json' },
      { name: 'auth pages', group: 'pages', url: at(m.authOrigin, '/login'), kind: 'html-meta' },
    );
  }
  if (m.emailIssuer) out.push({ name: 'email issuer', group: 'issuer', url: at(emailIssuerUrl(m), ISSUER_HEALTH_PATH), kind: 'json' });
  if (m.console) {
    out.push(
      { name: 'console worker', group: 'console', url: at(m.console.origin, BUILD_PATH), kind: 'json' },
      { name: 'console spa', group: 'console', url: at(m.console.origin, '/'), kind: 'html-meta' },
      { name: 'console-auth worker', group: 'console-auth', url: at(m.console.authOrigin, BUILD_PATH), kind: 'json' },
    );
  }
  if (m.files) out.push({ name: 'files worker', group: 'files', url: at(m.files.origin, BUILD_PATH), kind: 'json' });
  if (m.admin) {
    const w = m.admin.workerName;
    out.push({ name: 'admin worker', group: 'admin', url: `wrangler: ${w}`, kind: 'wrangler', wrangler: { worker: w, app: 'admin', accountId: m.cloudflare.accountId ?? null, login: "the API's Cloudflare account" } });
  }
  if (m.watchdog) {
    const w = m.watchdog.cloudflare.workerName;
    out.push({
      name: 'watchdog worker',
      group: 'watchdog',
      url: `wrangler: ${w}`,
      kind: 'wrangler',
      wrangler: { worker: w, app: 'watchdog', accountId: m.watchdog.cloudflare.accountId, login: "the watchdog's own Cloudflare account (watchdog.cloudflare.accountId)" },
    });
  }
  return out;
}

/** `--only`/`--skip` values: comma-separated or repeated, each a known group. */
export function parseGroups(values: readonly string[], flag: string): Group[] {
  const out: Group[] = [];
  for (const v of values.flatMap((x) => x.split(',')).map((x) => x.trim())) {
    if (!(GROUPS as readonly string[]).includes(v)) throw new CliError(`--${flag}: unknown group "${v}" (one of ${GROUPS.join(', ')})`);
    if (!out.includes(v as Group)) out.push(v as Group);
  }
  return out;
}

export interface Selection {
  /** The groups read, in GROUPS order. */
  groups: Group[];
  /** Groups the manifest has that this run doesn't read. */
  notRead: Group[];
  /** Lines to print about what isn't read and why. */
  notes: string[];
}

/** Which of the manifest's groups to read: `--only`'s (each must be in the manifest), or all but `--skip`'s and the opt-in ones. */
export function selectGroups(m: Manifest, targets: readonly Target[], only: readonly Group[], skip: readonly Group[]): Selection {
  if (only.length > 0 && skip.length > 0) throw new CliError('Pass --only or --skip, not both');
  // `evm` has no build id to read: it is there when the manifest has evm.sponsor (D849).
  // `near-reviewed` neither: it is there when core records reviewed NEAR contracts for the env (D885).
  // `reviewed-programs` reads Sodax's mainnet programs, the same record for every env: always there.
  const present = GROUPS.filter((g) => targets.some((t) => t.group === g) || (g === 'evm' && m.evm?.sponsor !== undefined) || (g === 'near-reviewed' && hasReviewedNear(m)) || g === 'reviewed-programs');
  for (const g of only) if (!present.includes(g)) throw new CliError(`envs/${m.name}.json has no ${g}: nothing of it is deployed to check`);
  const groups = only.length > 0 ? present.filter((g) => only.includes(g)) : present.filter((g) => !skip.includes(g) && !OPT_IN_GROUPS.includes(g));
  if (groups.length === 0) throw new CliError('Nothing to check: every group is skipped');
  const notRead = present.filter((g) => !groups.includes(g));
  const notes: string[] = [];
  const skipped = notRead.filter((g) => skip.includes(g) || only.length > 0);
  if (skipped.length > 0) notes.push(`not read (${only.length > 0 ? '--only' : '--skip'}): ${skipped.join(', ')}`);
  if (only.length === 0 && notRead.includes('watchdog') && !skip.includes('watchdog')) {
    notes.push(`the watchdog (${m.watchdog!.cloudflare.workerName}) is on its own Cloudflare account (D86) and not read by default: check it with \`deploy-check ${m.name} --only watchdog\`, logged in to that account`);
  }
  if (only.length === 0 && notRead.includes('near-reviewed') && !skip.includes('near-reviewed')) {
    notes.push(`${m.name}'s reviewed NEAR contracts (D885) are not read by default: check them with \`deploy-check ${m.name} --only near-reviewed\` (or \`check-reviewed-near ${m.name}\`)`);
  }
  if (only.length === 0 && notRead.includes('reviewed-programs') && !skip.includes('reviewed-programs')) {
    notes.push(`Sodax's programs (mainnet) are not read by default: check them with \`deploy-check ${m.name} --only reviewed-programs\` (or \`check-reviewed-programs ${m.name}\`)`);
  }
  return { groups, notRead, notes };
}

/** Whether core records reviewed NEAR contracts for this env (REVIEWED_NEAR_DEPLOYS). */
const hasReviewedNear = (m: Manifest): boolean => Object.hasOwn(REVIEWED_NEAR_DEPLOYS, m.name) && Object.keys(REVIEWED_NEAR_DEPLOYS[m.name] ?? {}).length > 0;

export interface Observed {
  name: string;
  url: string;
  build: BuildId | null;
  /** Why no build id was read (a fixed phrase, at most a status, or wrangler's own error lines), or null. */
  problem: string | null;
}

/** Up to `limit` bytes of the body, as text, and whether there was more (the rest is not downloaded). */
async function readPrefix(res: Response, limit: number): Promise<{ text: string; truncated: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) return { text: '', truncated: false };
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { text: Buffer.concat(chunks).toString('utf8'), truncated: false };
    chunks.push(value);
    total += value.byteLength;
    if (total >= limit) {
      await reader.cancel().catch(() => undefined);
      return { text: Buffer.concat(chunks).subarray(0, limit).toString('utf8'), truncated: total > limit };
    }
  }
}

const UNSTAMPED = 'not stamped: deployed without its deploy script (a raw wrangler deploy?)';

/** The build id in a JSON answer's `build`, or why there is none. */
function fromJson(text: string, truncated: boolean): { build: BuildId | null; problem: string | null } {
  if (truncated) return { build: null, problem: 'answer too large' };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { build: null, problem: 'answer is not JSON' };
  }
  if (typeof body !== 'object' || body === null || !('build' in body)) return { build: null, problem: 'no build id: deployed before D384 (D406 for the console, console-auth and files Workers)' };
  const value = (body as { build: unknown }).build;
  if (value === null) return { build: null, problem: UNSTAMPED };
  const build = parseBuildId(value);
  return build ? { build, problem: null } : { build: null, problem: 'malformed build id' };
}

/** Reads one piece's build id over HTTP. Never throws: a network failure, a redirect or another status is its problem. */
export async function observe(t: Target, fetchFn: typeof fetch = fetch): Promise<Observed> {
  const result = (build: BuildId | null, problem: string | null): Observed => ({ name: t.name, url: t.url, build, problem });
  let res: Response;
  try {
    res = await fetchFn(t.url, {
      redirect: 'manual',
      headers: { 'user-agent': 'hana-deploy-check', 'cache-control': 'no-cache', accept: t.kind === 'json' ? 'application/json' : '*/*' },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  } catch {
    return result(null, 'unreachable');
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => undefined);
    return result(null, res.status >= 300 && res.status < 400 ? `redirected (HTTP ${res.status})` : `HTTP ${res.status}`);
  }
  try {
    if (t.kind === 'json') {
      const { text, truncated } = await readPrefix(res, BODY_LIMIT);
      const { build, problem } = fromJson(text, truncated);
      return result(build, problem);
    }
    if (t.kind === 'vault-js') {
      const build = parseVaultBanner((await readPrefix(res, BANNER_LIMIT)).text);
      return result(build, build ? null : 'no build id in the bundle: built before D384, or not by the web build');
    }
    const build = parseBuildMeta((await readPrefix(res, BODY_LIMIT)).text);
    return result(build, build ? null : 'no build id in the page: built before D384 (D406 for the console SPA), or not by its build');
  } catch {
    return result(null, 'the answer could not be read');
  }
}

// ---- wrangler: the admin's and the watchdog's deployed version ----

export interface WranglerResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** `wrangler <argv>` as installed in `apps/<app>`, with these env vars added; its stdout and stderr apart. */
export type WranglerRun = (app: string, argv: string[], env: Record<string, string>) => WranglerResult;

/** The deployment serving the Worker now (read-only). */
export const deploymentStatusArgv = (worker: string): string[] => ['deployments', 'status', '--name', worker, '--json'];
/** One version's metadata: its bindings, plain-text vars with their values, secrets by name only (read-only). */
export const versionViewArgv = (versionId: string, worker: string): string[] => ['versions', 'view', versionId, '--name', worker, '--json'];

const VERSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The JSON wrangler printed (from its first `{`), or null. */
function jsonOut(stdout: string): unknown {
  const i = stdout.indexOf('{');
  if (i < 0) return null;
  try {
    return JSON.parse(stdout.slice(i));
  } catch {
    return null;
  }
}

/** The versions a deployment serves, with their traffic share, or null for anything else. */
export function deployedVersions(out: unknown): { id: string; percentage: number }[] | null {
  const versions = (out as { versions?: unknown } | null)?.versions;
  if (!Array.isArray(versions) || versions.length === 0) return null;
  const parsed = versions.map((v: unknown) => {
    const { version_id: id, percentage } = (v ?? {}) as { version_id?: unknown; percentage?: unknown };
    return typeof id === 'string' && VERSION_ID_RE.test(id) && typeof percentage === 'number' ? { id, percentage } : null;
  });
  return parsed.every((v) => v !== null) ? (parsed as { id: string; percentage: number }[]) : null;
}

/** The HANA_BUILD var of a version's metadata (`resources.bindings`), or why there is none. Reads nothing else. */
export function versionBuild(out: unknown): { build: BuildId | null; problem: string | null } {
  const bindings = (out as { resources?: { bindings?: unknown } } | null)?.resources?.bindings;
  if (!Array.isArray(bindings)) return { build: null, problem: 'wrangler versions view printed something unexpected' };
  const var_ = bindings.find((b: unknown) => (b as { name?: unknown } | null)?.name === BUILD_VAR) as { type?: unknown; text?: unknown } | undefined;
  if (!var_) return { build: null, problem: `${UNSTAMPED}, or before D406` };
  if (var_.type !== 'plain_text') return { build: null, problem: `${BUILD_VAR} is not a plain-text var` };
  const build = parseBuildId(var_.text);
  return build ? { build, problem: null } : { build: null, problem: 'malformed build id' };
}

/** The last lines of wrangler's own error output, control characters removed, for a failure message. */
function stderrTail(stderr: string): string {
  const lines = stderr
    .replace(/\u001b\[[0-9;]*m/gu, '')
    .split('\n')
    .map((l) => [...l].filter((c) => c >= ' ' && c !== '\u007f').join('').trim().slice(0, 200))
    .filter((l) => l !== '');
  return lines.length > 0 ? `:\n${lines.slice(-4).map((l) => `    ${l}`).join('\n')}` : '';
}

/** Reads a Worker's build id from its deployed version's metadata. Never throws. */
export function observeWrangler(t: Target, run: WranglerRun): Observed {
  const result = (build: BuildId | null, problem: string | null): Observed => ({ name: t.name, url: t.url, build, problem });
  const w = t.wrangler!;
  if (w.accountId === 'UNSET') return result(null, 'watchdog.cloudflare.accountId is UNSET in the manifest: no account to read');
  const env: Record<string, string> = w.accountId ? { CLOUDFLARE_ACCOUNT_ID: w.accountId } : {};
  const failed = (what: string, res: WranglerResult) => result(null, `wrangler ${what} failed (exit ${res.status}): logged in to ${w.login}?${stderrTail(res.stderr)}`);

  const status = run(w.app, deploymentStatusArgv(w.worker), env);
  if (status.status !== 0) return failed('deployments status', status);
  const versions = deployedVersions(jsonOut(status.stdout));
  if (!versions) return result(null, 'wrangler deployments status printed something unexpected');
  if (versions.length !== 1 || versions[0]!.percentage !== 100) {
    return result(null, `a gradual deployment is in progress (${versions.map((v) => `${v.percentage}%`).join(' / ')}): finish it or roll it back, then check`);
  }
  const view = run(w.app, versionViewArgv(versions[0]!.id, w.worker), env);
  if (view.status !== 0) return failed('versions view', view);
  const { build, problem } = versionBuild(jsonOut(view.stdout));
  return result(build, problem);
}

/** Runs the wrangler installed in `apps/<app>` from a fresh empty directory, so no wrangler config (generated for whatever env) applies. */
export function defaultWrangler(app: string, argv: string[], env: Record<string, string>): WranglerResult {
  const bin = join(repoRoot, 'apps', app, 'node_modules', '.bin', 'wrangler');
  if (!existsSync(bin)) return { status: 127, stdout: '', stderr: `wrangler is not installed in apps/${app}: run corepack pnpm install` };
  const cwd = mkdtempSync(join(tmpdir(), 'hana-deploy-check-'));
  try {
    const res = spawnSync(bin, argv, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: wranglerChildEnv(process.env, { WRANGLER_SEND_METRICS: 'false', CI: '1', ...env }, cwd) });
    if (res.error) return { status: 1, stdout: '', stderr: res.error.message };
    return { status: res.status ?? 1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

// ---- judging ----

export interface Findings {
  failures: string[];
  warnings: string[];
}

/** The failures and warnings for what was read, against this checkout (`head`, or null for `--skip-head`). */
export function judge(observed: readonly Observed[], head: LocalBuild | null, opts: { strict?: boolean } = {}): Findings {
  const failures: string[] = [];
  const warnings: string[] = [];
  for (const o of observed) if (o.problem) failures.push(`${o.name}: ${o.problem} (${o.url})`);
  const stamped = observed.filter((o): o is Observed & { build: BuildId } => o.build !== null);
  if (head) {
    for (const o of stamped) if (o.build.commit !== head.commit) failures.push(`${o.name} runs ${o.build.id}, not this checkout's ${head.commit} (HEAD)`);
  } else if (new Set(stamped.map((o) => o.build.commit)).size > 1) {
    failures.push(`the pieces run different commits: ${stamped.map((o) => `${o.name} ${o.build.id}`).join(', ')}`);
  }
  for (const o of stamped) {
    if (!o.build.dirty) continue;
    const line = `${o.name} was deployed from a tree with uncommitted changes (${o.build.id}): its code is not exactly any commit`;
    (opts.strict ? failures : warnings).push(line);
  }
  if (head?.dirty) warnings.push(`this checkout has uncommitted changes: a deploy from it is stamped ${head.id}, and --d1 lists its migrations folder as it is, not HEAD's`);
  return { failures, warnings };
}

// ---- D1 migrations (--d1) ----

export interface D1Target {
  name: string;
  group: Group;
  db: string;
  dir: string;
  gen: string;
}

/** The D1 databases `--d1` lists for these groups (default: every group read by default), with the app directory whose wrangler.jsonc binds each. */
export function d1Targets(m: Manifest, groups?: readonly Group[]): D1Target[] {
  const app = (name: string) => join(repoRoot, 'apps', name);
  const all: D1Target[] = [{ name: 'api D1', group: 'api', db: m.cloudflare.d1Name, dir: app('api'), gen: `corepack pnpm --filter @hana-id/api gen ${m.name}` }];
  if (m.emailIssuer) all.push({ name: 'issuer D1', group: 'issuer', db: m.emailIssuer.cloudflare.d1Name, dir: app('email-issuer'), gen: `corepack pnpm --filter @hana-id/email-issuer gen ${m.name}` });
  if (m.console) all.push({ name: 'console D1', group: 'console', db: m.console.d1Name, dir: app('console'), gen: `corepack pnpm --filter @hana-id/console gen ${m.name} --d1-id <its id>` });
  if (m.watchdog) all.push({ name: 'watchdog D1', group: 'watchdog', db: m.watchdog.cloudflare.d1Name, dir: app('watchdog'), gen: `corepack pnpm --filter @hana-id/watchdog gen ${m.name} --d1-id <its id>` });
  return all.filter((t) => (groups ? groups.includes(t.group) : !OPT_IN_GROUPS.includes(t.group)));
}

/** `wrangler d1 migrations list` argv (through pnpm, in the app's directory). */
export const migrationsListArgv = (db: string): string[] => ['exec', 'wrangler', 'd1', 'migrations', 'list', db, '--remote'];

/** The migrations wrangler says are not applied ([] for none), or null when its output isn't one it prints. */
export function pendingMigrations(output: string): string[] | null {
  if (output.includes('No migrations to apply')) return [];
  if (!output.includes('Migrations to be applied')) return null;
  return [...new Set([...output.matchAll(/\b\d{4}_[A-Za-z0-9_-]+\.sql\b/gu)].map((m) => m[0]))];
}

export interface RunResult {
  status: number;
  output: string;
}

export interface D1Read {
  target: D1Target;
  /** The migrations of this checkout the database lacks ([] for none), or null when they could not be read. */
  pending: string[] | null;
  /** The failure line deploy-check prints (no config, a failed or odd list, or migrations missing), or null. */
  failure: string | null;
}

/**
 * `--d1`'s read of each database (read-only: `wrangler d1 migrations list <db> --remote` in the app's directory, on the
 * watchdog's account for its D1 (D86) and the API's for the others): deploy-check's and the deploy console's (D1086).
 */
export function readD1Migrations(
  m: Pick<Manifest, 'name'>,
  targets: readonly D1Target[],
  o: { pnpm: (dir: string, argv: string[], env?: Readonly<Record<string, string>>) => RunResult; hasConfig: (dir: string) => boolean; main: Record<string, string>; wd: Record<string, string> },
): D1Read[] {
  return targets.map((t) => {
    if (!o.hasConfig(t.dir)) return { target: t, pending: null, failure: `${t.name}: no wrangler config in ${t.dir.slice(repoRoot.length + 1)}; generate it for ${m.name} first: ${t.gen}` };
    const res = o.pnpm(t.dir, migrationsListArgv(t.db), t.group === 'watchdog' ? o.wd : o.main);
    const pending = res.status === 0 ? pendingMigrations(res.output) : null;
    if (res.status !== 0 || pending === null) {
      return { target: t, pending: null, failure: `${t.name}: wrangler d1 migrations list ${t.db} --remote ${res.status !== 0 ? `failed (exit ${res.status})` : 'printed something unexpected'} (is wrangler.jsonc generated for ${m.name}?):\n${tail(res.output)}` };
    }
    if (pending.length > 0) return { target: t, pending, failure: `${t.name}: ${t.db} lacks ${pending.length} migration(s) of this checkout: ${pending.join(', ')}` };
    return { target: t, pending, failure: null };
  });
}

export interface DeployCheckDeps {
  fetch?: typeof fetch;
  /** A local file's text, or null when it doesn't exist (`--usage-binding` reads apps/api/wrangler.jsonc). */
  readText?: (file: string) => string | null;
  localBuild?: () => LocalBuild;
  loadManifest?: (name: string) => Manifest;
  /** `pnpm <argv>` in `dir` with `env` added to this process's environment; stdout and stderr together. */
  pnpm?: (dir: string, argv: string[], env?: Readonly<Record<string, string>>) => RunResult;
  /** Where the shell's CLOUDFLARE_ACCOUNT_ID is read (default process.env). */
  env?: Readonly<Record<string, string | undefined>>;
  /** `wrangler <argv>` of `apps/<app>`, outside any wrangler config (the admin's and the watchdog's version). */
  wrangler?: WranglerRun;
  /** True when `dir` has a wrangler config. */
  hasWranglerConfig?: (dir: string) => boolean;
  log?: (line: string) => void;
  /** Core's pinned delegate table for the `evm` group (default SPONSOR_DELEGATES). */
  pinnedDelegates?: PinnedDelegatesWithHash;
  /** The repository root whose contracts/evm-delegate artifacts the `evm` group compares with (default this checkout). */
  evmRoot?: string;
  /** The `pages` group's integrity read of the auth origin (default lib/deploy-check-integrity.ts, through `fetch`). */
  pageIntegrity?: (authOrigin: string, fetchFn: typeof fetch) => Promise<IntegrityResult>;
  /** The `pages` group's integrity read of the vault origin (default lib/deploy-check-integrity.ts, through `fetch`). */
  vaultIntegrity?: (vaultOrigin: string, fetchFn: typeof fetch, opts: { pagePk?: string }) => Promise<IntegrityResult>;
  /** The `reviewed-programs` group's record (default lib/reviewed-programs-record.ts). */
  programRecord?: ReviewedProgramRecord;
  /** The `reviewed-programs` group's pause before asking a provider again (default 2 s; tests make it instant). */
  programPause?: (ms: number) => Promise<void>;
  /** The `reviewed-programs` group's record of each network's last full pass (default the file, LAST_PASS_FILE). */
  programLastPass?: LastPassStore;
  /** The `reviewed-programs` group's clock, for the providers' head-age rule (default the real time; tests pin it). */
  now?: () => Date;
}

export function defaultPnpm(dir: string, argv: string[], env: Readonly<Record<string, string>> = {}): RunResult {
  const res = spawnSync('pnpm', argv, { cwd: dir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: wranglerChildEnv(process.env, { WRANGLER_SEND_METRICS: 'false', CI: '1', ...env }, dir) });
  if (res.error) return { status: 1, output: res.error.message };
  return { status: res.status ?? 1, output: `${res.stdout ?? ''}\n${res.stderr ?? ''}` };
}

export const defaultHasConfig = (dir: string): boolean => ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml'].some((f) => existsSync(join(dir, f)));

/**
 * The API Worker's secret NAMES (`wrangler secret list`, never a value), with apps/api's generated config (its
 * account) and the manifest's `cloudflare.accountId` when it names one. Throws when there is no config, the shell names
 * another account, or the list can't be read.
 */
export function apiSecretNames(
  m: Pick<Manifest, 'name' | 'cloudflare'>,
  run: (dir: string, argv: string[], env?: Readonly<Record<string, string>>) => RunResult = defaultPnpm,
  shellEnv: Readonly<Record<string, string | undefined>> = process.env,
  hasConfig: (dir: string) => boolean = defaultHasConfig,
): string[] {
  const dir = join(repoRoot, 'apps', 'api');
  if (!hasConfig(dir)) throw new Error(`no wrangler config in apps/api: run \`corepack pnpm --filter @hana-id/api gen ${m.name}\` first`);
  const res = run(dir, secretListArgv(m.cloudflare.workerName), mainAccountEnv(m, shellEnv));
  const names = res.status === 0 ? secretNamesOf(res.output) : null;
  if (names === null) throw new Error(`could not list the API Worker's secret names (${m.cloudflare.workerName})`);
  return names;
}

/** The last lines of wrangler's output, for a failure message. */
const tail = (output: string): string =>
  output
    .trim()
    .split('\n')
    .slice(-8)
    .map((l) => `    ${l}`)
    .join('\n');

// ---- the usage ledger's binding (after PR 151's review, L11) ----

/** `wrangler hyperdrive get <id>` (read-only: one config's settings; the origin's password is never returned). */
export const hyperdriveGetArgv = (id: string): string[] => ['exec', 'wrangler', 'hyperdrive', 'get', id];

/** The `name` of a Hyperdrive config from `wrangler hyperdrive get`'s output (its JSON object), or null. */
export function hyperdriveNameOf(output: string): string | null {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(output.slice(start, end + 1)) as { name?: unknown };
    return typeof v.name === 'string' ? v.name : null;
  } catch {
    return null;
  }
}

/**
 * `gen` takes any well-formed Hyperdrive id, so a hand-typed id could bind the API's USAGE_DB to the admin's config
 * (the `usage_admin` role). This reads the id from the generated apps/api/wrangler.jsonc (this checkout's, the one a
 * deploy from here uploads) and asks wrangler for that config's name, which must be the manifest's
 * `usage.writerHyperdrive`. Only names and ids are printed. Untried against Cloudflare (D924): the parse takes the JSON
 * object in wrangler's output.
 */
export function checkUsageBinding(m: Manifest, configText: string | null, get: (id: string) => RunResult): { lines: string[]; failures: string[] } {
  const lines: string[] = [];
  const failures: string[] = [];
  const want = m.usage?.writerHyperdrive;
  if (!want) return { lines, failures: [`envs/${m.name}.json has no usage block: no USAGE_DB binding to check`] };
  if (configText === null) return { lines, failures: [`no apps/api/wrangler.jsonc: run \`corepack pnpm --filter @hana-id/api gen ${m.name}\` first`] };
  let config: { name?: unknown; hyperdrive?: { binding?: unknown; id?: unknown }[] };
  try {
    config = JSON.parse(configText.replace(/^\/\/.*\n/u, '')) as typeof config;
  } catch {
    return { lines, failures: ['apps/api/wrangler.jsonc is not the generator\'s JSON'] };
  }
  if (config.name !== m.cloudflare.workerName) return { lines, failures: [`apps/api/wrangler.jsonc is for ${String(config.name)}, not ${m.cloudflare.workerName}: run gen ${m.name}`] };
  const id = config.hyperdrive?.find((h) => h.binding === 'USAGE_DB')?.id;
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/u.test(id)) return { lines, failures: [`apps/api/wrangler.jsonc has no USAGE_DB binding: usage capture is off in this config`] };
  const res = get(id);
  const name = res.status === 0 ? hyperdriveNameOf(res.output) : null;
  if (name === null) return { lines, failures: [`could not read Hyperdrive config ${id}${res.status !== 0 ? `, exit ${res.status}` : ''}:\n${tail(res.output)}`] };
  lines.push(`  usage  USAGE_DB → Hyperdrive ${id} (${name})`);
  if (name === m.usage?.adminHyperdrive) failures.push(`USAGE_DB is bound to the admin's Hyperdrive config ${name} (role usage_admin), not ${want}: run gen ${m.name} --usage-hyperdrive-id <the id of ${want} in \`wrangler hyperdrive list\`>`);
  else if (name !== want) failures.push(`USAGE_DB is bound to Hyperdrive config ${name}, not ${want} (envs/${m.name}.json usage.writerHyperdrive)`);
  return { lines, failures };
}

// ---- usage capture and Hana's own org (Hana Home's billing) ----

/** A production network: anything but testnet (the manifest schema admits only testnet today; the rule is ready for mainnet). */
export const isProductionNetwork = (m: { network: string }): boolean => m.network !== 'testnet';

/** `usageCapture` of the API's `GET /v1/health` (true, false), or null when it can't be read or the API doesn't say. */
export async function readUsageCapture(m: Manifest, fetchFn: typeof fetch = fetch): Promise<boolean | null> {
  try {
    const res = await fetchFn(new URL('/v1/health', m.apiUrl).toString(), { redirect: 'error', signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (!res.ok) return null;
    const { text, truncated } = await readPrefix(res, BODY_LIMIT);
    if (truncated) return null;
    const v = (JSON.parse(text) as { usageCapture?: unknown }).usageCapture;
    return typeof v === 'boolean' ? v : null;
  } catch {
    return null;
  }
}

/**
 * What usage capture's state means for this env, as a failure or a note. On a production network capture must be on:
 * without ledger rows nothing is billed, and the nonce check records baselines and can't see a relayer key used outside
 * the API.
 */
export function judgeUsageCapture(m: Manifest, capture: boolean | null): { failure?: string; note?: string } {
  const production = isProductionNetwork(m);
  if (capture === true) return {};
  if (capture === false) {
    return production
      ? { failure: 'api: usage capture is off (no USAGE_DB) on a production network: nothing is billed and the relayer nonce check measures nothing; bind it (docs/operations.md "Usage capture")' }
      : { note: 'usage capture is off in the API: no usage is recorded and the relayer nonce check records baselines only' };
  }
  return production ? { failure: 'api: GET /v1/health does not say whether usage capture is on (an older API, or unreadable): on a production network it must be on' } : {};
}

/** `wrangler d1 execute` argv for the kind of one org (the id is an `org_…` id by the manifest's schema, so it is safe to quote). */
export const orgKindArgv = (db: string, orgId: string): string[] => ['exec', 'wrangler', 'd1', 'execute', db, '--remote', '--json', '--command', `SELECT kind FROM orgs WHERE id = '${orgId}'`];

/** The `kind` wrangler's JSON answer holds for the org: a string, null for no such org, undefined when the output isn't what wrangler prints. */
export function orgKindOf(output: string): string | null | undefined {
  const start = output.indexOf('[');
  if (start < 0) return undefined;
  try {
    const parsed = JSON.parse(output.slice(start, output.lastIndexOf(']') + 1)) as { results?: { kind?: unknown }[] }[];
    const rows = parsed[0]?.results;
    if (!Array.isArray(rows)) return undefined;
    if (rows.length === 0) return null;
    return typeof rows[0]!.kind === 'string' ? rows[0]!.kind : undefined;
  } catch {
    return undefined;
  }
}

/** `wrangler secret list` argv for one Worker: names only (Cloudflare never returns a secret's value). */
export const secretListArgv = (worker: string): string[] => ['exec', 'wrangler', 'secret', 'list', '--name', worker, '--format', 'json'];

/** The secret names in `wrangler secret list --format json`'s answer, or null when the output isn't what wrangler prints. */
export function secretNamesOf(output: string): string[] | null {
  const start = output.indexOf('[');
  if (start < 0) return null;
  try {
    const parsed = JSON.parse(output.slice(start, output.lastIndexOf(']') + 1)) as unknown;
    if (!Array.isArray(parsed)) return null;
    const names = parsed.map((e) => (typeof e === 'object' && e !== null && typeof (e as { name?: unknown }).name === 'string' ? (e as { name: string }).name : null));
    return names.every((n): n is string => n !== null) ? names : null;
  } catch {
    return null;
  }
}

/**
 * D851 as amended: outside `local*` envs (deploy-check never checks one) the relayer and the handlers read a sponsored
 * chain only through the keyed endpoint in the API secret `EVM_SPONSOR_RPC_<chainId>`, and the API keeps sponsorship
 * off without it. One failure per chain whose secret the API Worker doesn't have, saying what to upload.
 */
export function sponsorRpcSecretFailures(m: Manifest, names: readonly string[]): { failures: string[]; lines: string[] } {
  const failures: string[] = [];
  const lines: string[] = [];
  const worker = m.cloudflare.workerName;
  for (const id of Object.keys(m.evm?.sponsor?.chains ?? {})) {
    const secret = `EVM_SPONSOR_RPC_${id}`;
    if (names.includes(secret)) lines.push(`  evm ${id}  secret ${secret} is set on ${worker} (its name only: the value is never read)`);
    else
      failures.push(
        `evm ${id}: the API Worker ${worker} has no secret ${secret}, the relayer's trusted read endpoint (required outside local* envs; without it sponsorship stays off): upload it with \`corepack pnpm --dir apps/api exec wrangler secret put ${secret}\` (docs/go-live-after-freeze.md step 4.12)`,
      );
  }
  return { failures, lines };
}

/** Runs the check; returns the exit code (0: every piece read on one commit, HEAD's unless --skip-head). */
export async function deployCheck(argv: readonly string[], deps: DeployCheckDeps = {}): Promise<number> {
  const args = parseCli(argv, { booleans: ['d1', 'skip-head', 'strict', 'usage-binding'], multiple: ['only', 'skip'] });
  if (args.positionals.length !== 1) throw new CliError('Name one env');
  const envName = args.positionals[0]!;
  if (envName.startsWith('local')) throw new CliError('local* envs run on wrangler dev, never deployed: nothing to check');
  const only = parseGroups(args.list('only'), 'only');
  const skip = parseGroups(args.list('skip'), 'skip');
  const m = (deps.loadManifest ?? loadEnv)(envName);
  const log = deps.log ?? ((line: string) => console.log(line));
  const shellEnv = deps.env ?? process.env;
  if (args.flag('usage-binding')) {
    const dir = join(repoRoot, 'apps', 'api');
    const main = mainAccountEnv(m, shellEnv);
    const config = (deps.readText ?? ((f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : null)))(join(dir, 'wrangler.jsonc'));
    const r = checkUsageBinding(m, config, (id) => (deps.pnpm ?? defaultPnpm)(dir, hyperdriveGetArgv(id), main));
    for (const l of r.lines) log(l);
    for (const f of r.failures) log(`FAIL: ${f}`);
    if (r.failures.length === 0) log(`OK: ${m.name}'s API config binds USAGE_DB to ${m.usage?.writerHyperdrive}`);
    return r.failures.length ? 1 : 0;
  }
  const all = checkTargets(m);
  const selection = selectGroups(m, all, only, skip);
  const targets = all.filter((t) => selection.groups.includes(t.group));
  // The API's account for wrangler (the manifest's, when it names one), checked against the shell before anything is
  // read whenever a group on that account is: a watchdog-only run (its own account, D86) doesn't need it.
  const onMainAccount = selection.groups.some((g) => g !== 'watchdog' && g !== 'near-reviewed' && g !== 'reviewed-programs');
  const main: Record<string, string> = onMainAccount ? mainAccountEnv(m, shellEnv) : {};
  // The watchdog's own account, for its D1 list (PR 273's review: wrangler's `d1 migrations list --remote` asked the
  // login before it read the config's account_id, until 4.158.0), checked against the shell the same way when the
  // watchdog is read.
  const wd: Record<string, string> = selection.groups.includes('watchdog') ? watchdogAccountEnv(m, shellEnv) : {};
  const head = (deps.localBuild ?? localBuild)();

  // Over HTTP at once; then wrangler's, one after another (each a child process).
  const http = await Promise.all(targets.filter((t) => t.kind !== 'wrangler').map((t) => observe(t, deps.fetch ?? fetch)));
  const wrangler = deps.wrangler ?? defaultWrangler;
  const viaWrangler = targets.filter((t) => t.kind === 'wrangler').map((t) => observeWrangler(t, wrangler));
  const byName = new Map([...http, ...viaWrangler].map((o) => [o.name, o]));
  const observed = targets.map((t) => byName.get(t.name)!);

  log(`${m.name}: this checkout is ${head.id} (HEAD ${head.head})`);
  const width = Math.max(...observed.map((o) => o.name.length));
  for (const o of observed) log(`  ${o.name.padEnd(width)}  ${o.build ? o.build.id.padEnd(18) : 'none'.padEnd(18)}  ${o.url}`);
  for (const n of selection.notes) log(`note: ${n}`);
  const { failures, warnings } = judge(observed, args.flag('skip-head') ? null : head, { strict: args.flag('strict') });

  // D994: the vault's module, then the auth pages' scripts and stylesheet, against the integrity values their pages
  // name them with. `--skip-head` too: every env runs a D994 build (D1012).
  if (selection.groups.includes('pages') && m.vaultOrigin && m.authOrigin) {
    const pagePk = m.near?.demoStampsPublishableKey;
    const vault = await (deps.vaultIntegrity ?? checkVaultIntegrity)(m.vaultOrigin, deps.fetch ?? fetch, pagePk ? { pagePk } : {});
    const integrity = await (deps.pageIntegrity ?? checkPageIntegrity)(m.authOrigin, deps.fetch ?? fetch);
    for (const r of [vault, integrity]) {
      for (const l of r.lines) log(l);
      for (const n of r.notes) log(`note: ${n}`);
      failures.push(...r.failures);
    }
  }

  // Usage capture (the API says in its health answer): required on a production network.
  if (selection.groups.includes('api')) {
    const capture = judgeUsageCapture(m, await readUsageCapture(m, deps.fetch ?? fetch));
    if (capture.failure) failures.push(capture.failure);
    if (capture.note) log(`note: ${capture.note}`);
  }
  // Hana's own org for the Home derives no partner pays for: a production network must name one.
  if (isProductionNetwork(m) && m.hanaOrgId === undefined && selection.groups.includes('api')) failures.push('manifest: no hanaOrgId on a production network: the Hana Home derives Hana pays for would be recorded for org_legacy');
  // Who runs the NEAR providers (D903): on a production network two named, different operators. The schema refuses it
  // too; checked again here, as the other production rules are, whatever groups are read.
  if (isProductionNetwork(m)) for (const p of nearOperatorProblems(m)) failures.push(`manifest: ${p.path.join('.')}: ${p.message}`);
  // Who runs the pinned CKD key's sources (D904): on a production network every recorded host named, MIN_CKD_SOURCES
  // different operators among them. The same: the schema refuses it too, checked again here whatever groups are read.
  if (isProductionNetwork(m)) for (const p of ckdSourceOperatorProblems(m)) failures.push(`manifest: ${p.path.join('.')}: ${p.message}`);
  // One host, one operator (D904, after PR 133's review): on every network, as the schema; again here for a manifest
  // handed in another way.
  for (const p of operatorConflictProblems(m)) failures.push(`manifest: ${p.path.join('.')}: ${p.message}`);

  // EVM sponsorship (D849): only for a manifest with evm.sponsor, so an env without it prints nothing new.
  const evmRead = selection.groups.includes('evm') && m.evm?.sponsor !== undefined;
  if (evmRead) {
    const evm = await checkEvmSponsor(m.evm!.sponsor!, { fetch: deps.fetch ?? fetch, pinned: deps.pinnedDelegates ?? SPONSOR_DELEGATES, ...(deps.evmRoot ? { root: deps.evmRoot } : {}) });
    for (const l of evm.lines) log(l);
    failures.push(...evm.failures);
    warnings.push(...evm.warnings);
    // The trusted read endpoint's secret, by name (wrangler, logged in to the API's account as for the deploy).
    const pnpm = deps.pnpm ?? defaultPnpm;
    const dir = join(repoRoot, 'apps', 'api');
    if (!(deps.hasWranglerConfig ?? defaultHasConfig)(dir)) failures.push(`evm: no wrangler config in apps/api to list the API Worker's secret names with; run \`corepack pnpm --filter @hana-id/api gen ${m.name}\` first`);
    else {
      const res = pnpm(dir, secretListArgv(m.cloudflare.workerName), main);
      const names = res.status === 0 ? secretNamesOf(res.output) : null;
      if (names === null) failures.push(`evm: could not list the API Worker's secret names (${m.cloudflare.workerName})${res.status !== 0 ? `, exit ${res.status}` : ''}:\n${tail(res.output)}`);
      else {
        const rpc = sponsorRpcSecretFailures(m, names);
        for (const l of rpc.lines) log(l);
        failures.push(...rpc.failures);
      }
    }
  }

  // Journear's reviewed NEAR calls (D885): only with --only near-reviewed, for an env core records.
  const nearReviewedRead = selection.groups.includes('near-reviewed');
  if (nearReviewedRead) {
    const r = await checkReviewedNear(m, { fetch: deps.fetch ?? fetch });
    for (const l of r.lines) log(l);
    failures.push(...r.failures);
  }
  // Sodax's programs (piece E): only with --only reviewed-programs; mainnet reads, nothing sent.
  const programsRead = selection.groups.includes('reviewed-programs');
  if (programsRead) {
    const r = await checkReviewedPrograms({ fetch: deps.fetch ?? fetch, ...(deps.now ? { now: deps.now } : {}), ...(deps.programRecord ? { record: deps.programRecord } : {}), ...(deps.programPause ? { pause: deps.programPause } : {}) });
    for (const l of r.lines) log(l);
    for (const a of r.affects) log(`  reviewed-programs  affected: ${a}`);
    // A trusted partner's change (Sodax's): for a person to read, never a failure, so it never blocks the deploy.
    for (const l of trustedNoteLines(r, '  reviewed-programs  ')) log(l);
    if (r.trustedNotes.length > 0) warnings.push(`reviewed-programs: ${r.trustedNotes.length} trusted-partner note${r.trustedNotes.length === 1 ? '' : 's'} above (Sodax's; not failures: docs/operations.md "Sodax upgrade watch", "A trusted partner's note")`);
    // A watched counter that moved (D1140): for a person to read, never a failure.
    for (const n of r.notices) for (const l of noticeLines(n, '  reviewed-programs  ')) log(l);
    if (r.notices.length > 0) warnings.push(`reviewed-programs: ${r.notices.length} notice${r.notices.length === 1 ? '' : 's'} above for a person to read (not failures; docs/operations.md "Sodax upgrade watch", "A notice")`);
    // Providers not answering still fail the group (the check couldn't run); the line says so, not "switch off".
    if (r.verdict === 'unavailable') log(`  reviewed-programs  ${unavailableSummary(r.down, r.trustedNotes.length)}`);
    // The failures first: nothing after them (the record below) can hide them.
    failures.push(...r.failures);
    // The 2-day limit: the same record of each network's last full pass as check-reviewed-programs (never throws).
    for (const l of outageLimit(r, deps.programRecord ?? REVIEWED_PROGRAM_RECORD, deps.programLastPass ?? fileLastPassStore(), (deps.now ?? (() => new Date()))())) log(`  reviewed-programs  ${l}`);
  }

  if (args.flag('d1')) {
    const pnpm = deps.pnpm ?? defaultPnpm;
    const hasConfig = deps.hasWranglerConfig ?? defaultHasConfig;
    // hanaOrgId must be an org that exists and is Hana's own (kind internal): a partner's id there would put the Home
    // derives Hana pays for on that partner's org.
    if (m.hanaOrgId !== undefined && m.console && selection.groups.includes('console')) {
      const dir = join(repoRoot, 'apps', 'console');
      if (!hasConfig(dir)) failures.push(`hanaOrgId: no wrangler config in apps/console to read the org with; generate it for ${m.name} first`);
      else {
        const res = pnpm(dir, orgKindArgv(m.console.d1Name, m.hanaOrgId), main);
        const kind = res.status === 0 ? orgKindOf(res.output) : undefined;
        if (kind === undefined) failures.push(`hanaOrgId: could not read org ${m.hanaOrgId} from ${m.console.d1Name}${res.status !== 0 ? ` (exit ${res.status})` : ''}:\n${tail(res.output)}`);
        else if (kind === null) failures.push(`hanaOrgId: no org ${m.hanaOrgId} in ${m.console.d1Name}: create Hana's internal org in the admin console and name its id`);
        else if (kind !== 'internal') failures.push(`hanaOrgId: org ${m.hanaOrgId} is of kind ${kind}, not internal: Hana's Home derives would be recorded for a partner's org`);
        else log(`  hanaOrgId  ${m.hanaOrgId} exists and is internal (${m.console.d1Name})`);
      }
    } else if (m.hanaOrgId !== undefined && !m.console) failures.push('hanaOrgId: the manifest names an org but has no console block to hold it');
    for (const r of readD1Migrations(m, d1Targets(m, selection.groups), { pnpm, hasConfig, main, wd })) {
      if (r.failure) failures.push(r.failure);
      else log(`  ${r.target.name.padEnd(width)}  every migration of this checkout is applied (${r.target.db})`);
    }
  }

  for (const w of warnings) log(`warning: ${w}`);
  for (const f of failures) log(`FAIL: ${f}`);
  const scope = selection.notRead.length > 0 ? `; not read: ${selection.notRead.join(', ')}` : '';
  const evmOk = evmRead ? '; EVM sponsorship checked' : '';
  const chainReads = [evmRead ? 'EVM sponsorship' : '', nearReviewedRead ? 'reviewed NEAR contracts' : '', programsRead ? 'Sodax programs' : ''].filter(Boolean);
  const ok = observed.length === 0 ? `OK: ${m.name}'s ${chainReads.join(' and ')} ${chainReads.length === 1 && evmRead ? 'checks' : 'check'} out${scope}` : `OK: every piece of ${m.name} runs ${observed[0]?.build?.id ?? ''}${args.flag('skip-head') ? '' : ' (this checkout)'}${evmOk}${scope}`;
  log(failures.length === 0 ? ok : `${failures.length} failure(s)`);
  return failures.length === 0 ? 0 : 1;
}
