// deploy:env (D958): the one-command deploy of an env's Workers. The command runner, git, the verify record and the
// question are stand-ins: no test runs wrangler, pnpm or anything on the network. What is checked: the order of the
// commands is exactly the manual procedure's; the first failure stops the run and says what was deployed and how to
// resume; every refusal before anything runs; a pending migration or a reviewed contract out of place stops it before
// the first deploy; known refusal texts fail a step whatever its exit status; --from, --only, --dry-run, --yes and
// --skip-verify-check; the checkout checked before every deploy and check; and the real runners, on `node -e` only.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Manifest, manifestPath, parseManifest, repoRoot } from '@hana-id/env';
import { LOCAL_D1_PLACEHOLDER, adminFeedLine, rehearsalLine, usageCaptureLine } from '@hana-id/env/gen-report';
import { strictDeployLine } from '@hana-id/env/local-build';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Stamp, gitIn } from '../verify-stamp.mjs';
import { CliError } from '../lib/cli.ts';
import {
  type Cmd,
  type DeployEnvDeps,
  type GitRun,
  type GitWrite,
  type RunOptions,
  type RunResult,
  ADMIN_FEED_ON,
  DEPLOY_STEPS,
  checkRelayRoute,
  GEN_APPS,
  SCRIPT_BIN,
  deployEnv,
  deployTagRe,
  judgeAdminGen,
  judgeCommand,
  judgeD1List,
  judgeLedgerList,
  API_CRON,
  UNSEEN_NOTE,
  TRIGGERS_HEADER,
  deployedTargets,
  judgeApiDeploy,
  judgeDeploy,
  judgeStrictDeploy,
  judgeRollout,
  rolloutReads,
  rolloutLogText,
  rolloutStopWhy,
  strictReads,
  ADDRESS_FIELDS,
  addressRefusals,
  demoWorker,
  stampsWorker,
  STRICT_PLAN_LINES,
  strictStopWhy,
  strictOrigins,
  strictRefusals,
  localDay,
  plainText,
  showCmd,
  signalStatus,
  spawnRunner,
  deployTag,
  gitWriteEnv,
  gitWriteIn,
  tagPushArgv,
  nextDeployTag,
  tagEvent,
  tagMessage,
  terminalRunner,
  NOTED_VARIABLES,
  NO_DOTENV_SCAN,
  DOTENV_SCANNED,
  defaultDotEnvScan,
  dotEnvScanOf,
  notedNames,
  shellLine,
  previewRefusals,
} from '../lib/deploy-env.ts';
import { dotEnvAssigned } from '@hana-id/env/local-build';
import { redact } from '../lib/run-record.ts';
import type { RunEvent } from '../lib/run-record.ts';
import { testTempDir } from './temp.ts';
import { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD } from '@hana-id/core/evm-preview/permit2-pins';

/** sandbox-dev's staff mainnet demo chains (its `evm.mainnet.preview`: Base mainnet, and Sonic's one switch). */
const SWITCH_CHAINS: readonly number[] = [8453, 146];
/** The Permit2 pins awaiting the Tech Lead once both of those chains' are checked (the real list once they are). */
const CLEARED: readonly number[] = PERMIT2_PINS_AWAITING_TECH_LEAD.filter((id) => !SWITCH_CHAINS.includes(id));
import { apiDeployOutput } from './wrangler-output.ts';
import { dotEnvFiles, fakeDotEnv } from './dotenv-fs.ts';

// This checkout's .env files are never read; a test's fake ones are (dotenv-fs.ts).
vi.mock('node:fs', async (importOriginal) => (await import('./dotenv-fs.ts')).dotEnvFs(importOriginal));

const ENV = 'sandbox-dev';
const HEAD = '6576104a9541ae2a3d5d6378f6b2f539d00ffcf3';
const TREE = '266ac008bdae0000000000000000000000000000';
const OTHER = '0db0232781b3000000000000000000000000abcd';
const KEY = 'pk_test_Krd4BctwkZYeHB2yTqnV3HgAGX6huXXWZ';
const MANIFEST = readFileSync(manifestPath(ENV), 'utf8');
// Noon UTC: 3 December's local day in every zone from UTC−12 to UTC+11, and never 2 December (the last deploy tag the
// fake git lists), so the deploy tag's tests (named by the local day, `localDay`) pass in any zone.
const T0 = Date.parse('2026-12-03T12:00:00Z');

/** sandbox-dev's main Cloudflare account (envs/sandbox-dev.json cloudflare.accountId): every command on it names it. */
const ACCOUNT = 'f0b1e2c42c3e5bd63992958a19d4abca';
const ON = `CLOUDFLARE_ACCOUNT_ID=${ACCOUNT} `;

/** The manual procedure (docs/operations.md "One-command deploy"; D950's order), as typed. */
const MANUAL = [
  'corepack pnpm install --frozen-lockfile',
  // sandbox-dev's watchdog shares the API's account (D125), so its commands name the same one.
  ...['api', 'console', 'email-issuer', 'watchdog', 'files', 'console-auth', 'admin'].map((a) => `${ON}corepack pnpm --filter @hana-id/${a} gen ${ENV}`),
  `${ON}corepack pnpm --filter @hana-id/files run deploy`,
  `${ON}corepack pnpm --filter @hana-id/api run deploy`,
  `${ON}corepack pnpm --filter @hana-id/api run deploy:pages`,
  `${ON}corepack pnpm --filter @hana-id/email-issuer run deploy`,
  `${ON}corepack pnpm --filter @hana-id/console run deploy`,
  `${ON}corepack pnpm --filter @hana-id/console-auth run deploy`,
  `${ON}corepack pnpm --filter @hana-id/admin run deploy`,
  `HANA_DEMO_ENV=${ENV} ${ON}corepack pnpm --filter @hana-id/demo run deploy`,
  `HANA_STAMPS_ENV=${ENV} HANA_STAMPS_PUBLISHABLE_KEY=${KEY.slice(0, 12)}… ${ON}corepack pnpm --filter @hana-id/stamps run deploy`,
  `${ON}corepack pnpm --filter @hana-id/watchdog run deploy`,
  `${ON}corepack pnpm --filter @hana-id/scripts run deploy-check ${ENV} --d1`,
  `${ON}corepack pnpm --filter @hana-id/scripts run deploy-check ${ENV} --only watchdog --d1`,
  `corepack pnpm --filter @hana-id/scripts run deploy-check ${ENV} --only near-reviewed`,
];
/** The read-only pre-flight, between the gens and the first deploy. */
const PREFLIGHT = [
  `${ON}corepack pnpm --filter @hana-id/scripts run deploy-check ${ENV} --skip-head`,
  `${ON}corepack pnpm --dir apps/api exec wrangler d1 migrations list hana-id-sandbox-dev --remote`,
  `${ON}corepack pnpm --dir apps/email-issuer exec wrangler d1 migrations list hana-id-email-issuer-sandbox-dev --remote`,
  `${ON}corepack pnpm --dir apps/console exec wrangler d1 migrations list hana-id-console-sandbox-dev --remote`,
  `${ON}corepack pnpm --dir apps/watchdog exec wrangler d1 migrations list hana-id-watchdog-sandbox-dev --remote`,
  `corepack pnpm --filter @hana-id/scripts run usage-migrate ${ENV}`,
  `corepack pnpm --filter @hana-id/scripts run deploy-check ${ENV} --only near-reviewed`,
];

interface GitOpts {
  head?: string | (() => string);
  status?: () => string;
  develop?: string | null;
  tags?: string[];
  listed?: string[];
  diff?: string;
  /** `git log --format=%s%x1f%b%x1e <prev>..<head>`'s output (the tag's message is drafted from it). */
  log?: string;
  /** envs/sandbox-dev.json at the last deploy tag (`git show <tag>:envs/…`; default: as now; null: git fails). */
  shown?: string | null;
}

function fakeGit(o: GitOpts = {}): GitRun {
  const ok = (stdout: string) => ({ status: 0, stdout: `${stdout}\n` });
  return (args) => {
    const k = args.join(' ');
    if (k === 'rev-parse --verify HEAD') return ok(typeof o.head === 'function' ? o.head() : (o.head ?? HEAD));
    if (k === 'rev-parse --verify HEAD^{tree}') return ok(TREE);
    if (k.startsWith('status ')) return { status: 0, stdout: o.status ? o.status() : '' };
    if (k === 'rev-parse --verify --quiet refs/remotes/origin/develop^{commit}') return o.develop === null ? { status: 1, stdout: '' } : ok(o.develop ?? HEAD);
    if (k.startsWith('tag --points-at')) return ok((o.tags ?? []).join('\n'));
    if (k.startsWith('tag --list')) return ok((o.listed ?? ['sandbox-dev-2026-12-02', 'sandbox-dev-2026-12-01']).join('\n'));
    if (k.startsWith('diff ')) return ok(o.diff ?? '');
    if (k.startsWith('log --format=%s%x1f%b%x1e ')) return ok(o.log ?? '');
    if (/^show sandbox-dev-[\d-]+[b-z]?:envs\/sandbox-dev\.json$/u.test(k)) return o.shown === null ? { status: 128, stdout: '' } : ok(o.shown ?? MANIFEST);
    throw new Error(`unexpected git ${k}`);
  };
}

const stampOf = (o: Partial<Stamp> = {}): Stamp => ({ commit: HEAD, tree: TREE, finishedAt: new Date(T0 - 3_600_000).toISOString(), ms: 560_000, skipped: [], runs: 1, oldestPassAt: new Date(T0 - 3_600_000).toISOString(), flaky: [], earlierFailures: [], ...o });

/** What each command prints when all is well. */
function normalOutput(c: Cmd): RunResult {
  const s = c.argv.join(' ');
  if (s.includes('@hana-id/admin gen')) return { code: 0, output: `wrote apps/admin/wrangler.jsonc (env sandbox-dev, worker hana-id-admin-sandbox-dev)\n${adminFeedLine('0123')}\n` };
  if (s.includes('@hana-id/api gen')) return { code: 0, output: `wrote apps/api/wrangler.jsonc (env sandbox-dev, worker hana-id-api-sandbox-dev)\n${usageCaptureLine('0123')}\n` };
  if (s.includes('migrations list')) return { code: 0, output: '✅ No migrations to apply!\n' };
  if (s.includes('deployments status --json')) return { code: 0, output: ONE_VERSION };
  if (s.includes('usage-migrate')) return { code: 0, output: 'sandbox-dev is up to date (11 applied)\n' };
  if (s.includes('--skip-head')) return { code: 0, output: 'OK: every piece of sandbox-dev runs 0db0232781b3\n' };
  if (s.includes('deploy-check')) return { code: 0, output: 'OK: every piece of sandbox-dev runs 6576104a9541 (this checkout)\n' };
  // What wrangler 4.172.1 prints at the end of a completed deploy; the pages step runs two.
  const done = 'Uploaded hana-id-x (3.10 sec)\nDeployed hana-id-x triggers (0.80 sec)\nCurrent Version ID: 0b6f2c1e-0000-4000-8000-000000000000\n';
  if (s.endsWith('run deploy:pages')) return { code: 0, output: done + done };
  // The API's deploy also lists its one trigger under "Deployed … triggers" (judgeApiDeploy), as wrangler 4.172.1 does.
  if (/@hana-id\/api run deploy( --strict)?$/u.test(s)) return { code: 0, output: apiDeployOutput() };
  if (/ run deploy$/u.test(s)) return { code: 0, output: done };
  return { code: 0, output: 'ok\n' };
}

const DONE_ONCE = 'Current Version ID: 0b6f2c1e-0000-4000-8000-000000000000\n';

/** `wrangler deployments status --json` of a Worker with one version at 100% (wrangler 4.172.1's shape). */
const deployment = (versions: { version_id: string; percentage: number }[]) =>
  `${JSON.stringify({ id: 'd-1', source: 'wrangler', strategy: 'percentage', author_email: 'dev@example.com', annotations: {}, versions, created_on: '2026-12-02T10:00:00Z' }, null, 2)}\n`;
const ONE_VERSION = deployment([{ version_id: '0b6f2c1e-0000-4000-8000-000000000000', percentage: 100 }]);

/** What the live API answers the relay route's preflight, by default: an API with D984's fixed route. */
const relayRouteOk = (): Response =>
  new Response(null, { status: 204, headers: { 'access-control-allow-origin': VAULT, 'access-control-allow-headers': 'content-type, x-hana-relay-id, x-hana-relay-key', 'access-control-max-age': '7200' } });
const API = JSON.parse(MANIFEST).apiUrl as string;
const VAULT = JSON.parse(MANIFEST).vaultOrigin as string;

interface Fetched {
  url: string;
  method: string;
  headers: Record<string, string>;
  redirect: string | undefined;
}

interface Harness {
  code: number;
  ran: string[];
  /** The reads of the API's relay route (no test touches the network). */
  fetched: Fetched[];
  /** The waits between its tries (none is waited for). */
  slept: number[];
  /** The run's order: commands and, as `fetch <url>`, the relay route read. */
  order: string[];
  out: string;
  asked: string[];
  logDir: string;
  /** The commands run on the terminal (the deploys). */
  terminal: string[];
  /** The git commands that write (the deploy tag and its push). */
  writes: string[][];
  /** The run's events (D1086). */
  events: RunEvent[];
}

async function harness(argv: string[], o: { git?: GitOpts; manifest?: string | null; pins?: Readonly<Record<number, string>>; awaiting?: readonly number[]; env?: NodeJS.ProcessEnv; stamp?: Stamp | null; answer?: string; interactive?: boolean; respond?: (c: Cmd, shown: string) => RunResult | undefined; interruptAfter?: number; relayRoute?: () => Response | Promise<Response>; write?: GitWrite; noEvents?: boolean; onEvent?: (e: RunEvent) => void; logDir?: () => string; dotEnv?: (() => string[]) | 'files' } = {}): Promise<Harness> {
  const writes: string[][] = [];
  const events: RunEvent[] = [];
  const ran: string[] = [];
  const fetched: Fetched[] = [];
  const slept: number[] = [];
  const order: string[] = [];
  const lines: string[] = [];
  const asked: string[] = [];
  const terminal: string[] = [];
  const logDir = testTempDir('deploy-env-');
  let t = T0;
  const deps: DeployEnvDeps = {
    readManifestText: () => (o.manifest === undefined ? MANIFEST : o.manifest),
    ...(o.pins ? { permit2Pins: o.pins } : {}),
    // sandbox-dev's Sonic switch refuses while its Permit2 pins await the Tech Lead (tested on its own): the other
    // cases run on the list as it will be after those checks.
    permit2Awaiting: o.awaiting ?? CLEARED,
    git: fakeGit(o.git),
    readStamp: () => (o.stamp === undefined ? stampOf() : o.stamp),
    env: o.env ?? {},
    // The test's scan, or none (`null`, the only opt-out; dotEnvScanOf); 'files': the real scan (on dotenv-fs.ts's fakes).
    ...(o.dotEnv === 'files' ? {} : { dotEnv: o.dotEnv ?? null }),
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      fetched.push({ url, method: init?.method ?? 'GET', headers: { ...(init?.headers as Record<string, string>) }, redirect: init?.redirect });
      order.push(`fetch ${url}`);
      return (o.relayRoute ?? relayRouteOk)();
    }) as typeof fetch,
    sleep: async (ms) => {
      slept.push(ms);
    },
    run: async (c: Cmd, _log: string, ro: RunOptions) => {
      const shown = showCmd(c);
      ran.push(shown);
      order.push(shown);
      if (ro.terminal) terminal.push(shown);
      return o.respond?.(c, shown) ?? normalOutput(c);
    },
    ask: async (q) => {
      asked.push(q);
      return o.answer ?? ENV;
    },
    interactive: () => o.interactive ?? true,
    log: (l) => lines.push(l),
    logDir: o.logDir ?? (() => logDir),
    now: () => (t += 1000),
    interrupted: () => o.interruptAfter !== undefined && ran.length >= o.interruptAfter,
    gitWrite: (args) => {
      writes.push(args);
      return o.write?.(args) ?? { status: 0, output: args[0] === 'push' ? `To https://github.com/Hana-Technology/hana-id.git\n * [new tag]         ${args.at(-1)!.split(':')[0]!.slice('refs/tags/'.length)} -> ${args.at(-1)!.split(':')[0]!.slice('refs/tags/'.length)}\n` : '' };
    },
    ...(o.noEvents ? {} : { onEvent: o.onEvent ?? ((e: RunEvent) => events.push(e)) }),
  };
  const code = await deployEnv(argv, deps);
  return { code, ran, fetched, slept, order, out: lines.join('\n'), asked, logDir, terminal, writes, events };
}

const deploysOf = (ran: string[]) => ran.filter((r) => / run deploy(?::pages)?$/u.test(r));

describe("deploy:env: the manifest's Cloudflare account (2026-12-09)", () => {
  // The manifest without cloudflare.accountId: as before, no command names an account.
  const withoutAccount = (() => {
    const raw = JSON.parse(MANIFEST) as { cloudflare: Record<string, unknown>; watchdog: { cloudflare: Record<string, unknown> } };
    const { accountId: _a, ...cloudflare } = raw.cloudflare;
    return JSON.stringify({ ...raw, cloudflare });
  })();

  // A watchdog on its own account (D86), as outside sandbox-dev.
  const WD = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  const ownWatchdog = (() => {
    const raw = JSON.parse(MANIFEST) as { watchdog: { cloudflare: Record<string, unknown> } };
    const { sameAccountAsApi: _s, ...cloudflare } = raw.watchdog.cloudflare;
    return JSON.stringify({ ...raw, watchdog: { ...raw.watchdog, cloudflare: { ...cloudflare, accountId: WD } } });
  })();

  it("gives every command on the API account CLOUDFLARE_ACCOUNT_ID, and the watchdog's its own (D86; PR 273's review)", async () => {
    const seen: Cmd[] = [];
    const h = await harness([ENV, '--yes'], { manifest: ownWatchdog, respond: (c) => (seen.push(c), undefined) });
    expect(h.code).toBe(0);
    const named = seen.filter((c) => c.env.CLOUDFLARE_ACCOUNT_ID === ACCOUNT).map((c) => c.argv.join(' '));
    const watchdog = seen.filter((c) => c.argv.join(' ').includes('watchdog'));
    expect(watchdog.map((c) => c.argv.join(' '))).toEqual([
      `corepack pnpm --filter @hana-id/watchdog gen ${ENV}`,
      'corepack pnpm --dir apps/watchdog exec wrangler d1 migrations list hana-id-watchdog-sandbox-dev --remote',
      'corepack pnpm --filter @hana-id/watchdog run deploy',
      `corepack pnpm --filter @hana-id/scripts run deploy-check ${ENV} --only watchdog --d1`,
    ]);
    // wrangler's `d1 migrations list --remote` asks the login before it reads the config's account_id: named, always.
    for (const c of watchdog) expect(c.env.CLOUDFLARE_ACCOUNT_ID).toBe(WD);
    // The admin read that failed on 2026-12-09 runs inside deploy-check: both its runs get the account.
    expect(named).toContain(`corepack pnpm --filter @hana-id/scripts run deploy-check ${ENV} --skip-head`);
    expect(named).toContain(`corepack pnpm --filter @hana-id/scripts run deploy-check ${ENV} --d1`);
    expect(named.filter((c) => / run deploy(?::pages)?$/u.test(c))).toHaveLength(9);
    expect(named.filter((c) => / gen /u.test(c))).toHaveLength(6);
    // Neither install, the Neon ledger list nor the NEAR reads touch Cloudflare.
    expect(seen.filter((c) => /install|usage-migrate|near-reviewed/u.test(c.argv.join(' '))).every((c) => c.env.CLOUDFLARE_ACCOUNT_ID === undefined)).toBe(true);
  });

  it("a manifest without cloudflare.accountId: no command on the API's account names one, as before; the watchdog's name its own", async () => {
    const seen: Cmd[] = [];
    const h = await harness([ENV, '--yes'], { manifest: withoutAccount, respond: (c) => (seen.push(c), undefined) });
    expect(h.code).toBe(0);
    const named = seen.filter((c) => 'CLOUDFLARE_ACCOUNT_ID' in c.env).map((c) => c.argv.join(' '));
    expect(named).toEqual(seen.filter((c) => c.argv.join(' ').includes('watchdog')).map((c) => c.argv.join(' ')));
    expect(named).toHaveLength(4);
  });

  it("a watchdog on its own account: the shell's CLOUDFLARE_ACCOUNT_ID must be unset (each account's commands are checked against it)", async () => {
    const h = await harness([ENV, '--yes'], { manifest: ownWatchdog, env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } });
    expect(h.code).toBe(1);
    expect(h.ran).toEqual([]);
    expect(h.out).toContain(`REFUSED: CLOUDFLARE_ACCOUNT_ID in your shell names another Cloudflare account than envs/${ENV}.json watchdog.cloudflare.accountId (${WD}).`);
    expect((await harness([ENV, '--yes'], { manifest: ownWatchdog, env: { CLOUDFLARE_ACCOUNT_ID: WD } })).out).toContain(`cloudflare.accountId (${ACCOUNT})`);
    expect((await harness([ENV, '--yes'], { manifest: ownWatchdog })).code).toBe(0);
  });

  it("refuses a shell CLOUDFLARE_ACCOUNT_ID naming another account before anything runs; the manifest's own is fine", async () => {
    const other = 'ffffffffffffffffffffffffffffffff';
    const h = await harness([ENV, '--yes'], { env: { CLOUDFLARE_ACCOUNT_ID: other } });
    expect(h.code).toBe(1);
    expect(h.ran).toEqual([]);
    expect(h.out).toContain(`REFUSED: CLOUDFLARE_ACCOUNT_ID in your shell names another Cloudflare account than envs/${ENV}.json cloudflare.accountId (${ACCOUNT}). The scripts name the manifest's account themselves: unset CLOUDFLARE_ACCOUNT_ID (or set it to ${ACCOUNT}) and run this again.`);
    expect(h.out).not.toContain(other);
    expect((await harness([ENV, '--yes'], { env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } })).code).toBe(0);
    // Without an account in the manifest the API's commands leave the shell's alone, as before; the watchdog's account
    // is still checked (its gen refused such a shell before, part way through the run).
    const bare = await harness([ENV, '--yes'], { manifest: withoutAccount, env: { CLOUDFLARE_ACCOUNT_ID: other } });
    expect(bare.code).toBe(1);
    expect(bare.out).toContain(`watchdog.cloudflare.accountId (${ACCOUNT})`);
    expect(bare.out).not.toContain(`envs/${ENV}.json cloudflare.accountId`);
  });

  it("no API account in the manifest and the watchdog on its own: the refusal says to name cloudflare.accountId (PR 273's re-check)", async () => {
    const raw = JSON.parse(ownWatchdog) as { cloudflare: Record<string, unknown> };
    const { accountId: _a, ...cloudflare } = raw.cloudflare;
    const bareOwn = JSON.stringify({ ...raw, cloudflare });
    // A shell set to the API's account (the old advice for a login with several accounts) can't serve the watchdog too.
    const h = await harness([ENV, '--yes'], { manifest: bareOwn, env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } });
    expect(h.code).toBe(1);
    expect(h.ran).toEqual([]);
    expect(h.out).toContain(`watchdog.cloudflare.accountId (${WD}).`);
    expect(h.out).toContain(`name cloudflare.accountId in envs/${ENV}.json`);
    // With the API's account named, the advice isn't given (unsetting the shell's is enough).
    expect((await harness([ENV, '--yes'], { manifest: ownWatchdog, env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } })).out).not.toContain('name cloudflare.accountId in');
  });

  it('--from check (how the 2026-12-09 run was resumed) names the account on the check', async () => {
    const h = await harness([ENV, '--yes', '--from', 'check']);
    expect(h.code).toBe(0);
    expect(h.ran).toContain(`${ON}corepack pnpm --filter @hana-id/scripts run deploy-check ${ENV} --d1`);
  });
});

describe('deploy:env: the order', () => {
  it('runs the manual procedure exactly, in order, with the read-only pre-flight before the first deploy', async () => {
    const h = await harness([ENV, '--yes']);
    expect(h.code).toBe(0);
    // The whole sequence: install, the seven gens, the pre-flight, the ten deploys, the three checks.
    expect(h.ran).toEqual([...MANUAL.slice(0, 8), ...PREFLIGHT, ...MANUAL.slice(8)]);
    expect(h.out).toMatch(/OK: every piece of sandbox-dev runs 6576104a9541$/u);
    expect(h.out).toContain('Rollback point (read before the deploy): every piece on 0db0232781b3');
    expect(deploysOf(h.ran).map((r) => /@hana-id\/([\w-]+) run (deploy(?::pages)?)/u.exec(r)!.slice(1).join(' '))).toEqual([
      'files deploy',
      'api deploy',
      'api deploy:pages',
      'email-issuer deploy',
      'console deploy',
      'console-auth deploy',
      'admin deploy',
      'demo deploy',
      'stamps deploy',
      'watchdog deploy',
    ]);
  });

  it('hands the stamps deploy the manifest\'s public key and the env, and no other command a key', async () => {
    const seen: Cmd[] = [];
    await harness([ENV, '--yes'], { respond: (c) => (seen.push(c), undefined) });
    const stamps = seen.find((c) => c.argv.includes('@hana-id/stamps'))!;
    expect(stamps.env).toEqual({ HANA_STAMPS_ENV: ENV, HANA_STAMPS_PUBLISHABLE_KEY: KEY, CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(seen.find((c) => c.argv.includes('@hana-id/demo'))!.env).toEqual({ HANA_DEMO_ENV: ENV, CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    expect(seen.filter((c) => c !== stamps).some((c) => Object.keys(c.env).some((k) => /KEY/u.test(k)))).toBe(false);
  });

  it('writes a summary table (step, result, duration) and the summary file in the log folder', async () => {
    const h = await harness([ENV, '--yes']);
    expect(h.out).toMatch(/^step\s+result\s+duration$/mu);
    expect(h.out).toMatch(/^files\s+pass\s+\d/mu);
    expect(h.out).toMatch(/^migrations-api\s+pass \(hana-id-sandbox-dev: every migration applied\)/mu);
    expect(h.out).toMatch(/^total\s+pass\s+/mu);
    expect(h.out).toContain(`Logs: ${h.logDir}`);
    expect(readdirSync(h.logDir)).toContain('summary.txt');
    expect(readFileSync(join(h.logDir, 'summary.txt'), 'utf8')).toContain('OK: every piece of sandbox-dev runs 6576104a9541');
  });
});

describe('deploy:env: a failure', () => {
  it('stops at the first failure, names what was deployed and how to resume or roll back', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s.includes('@hana-id/console run deploy') ? { code: 1, output: 'boom\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(deploysOf(h.ran)).toEqual(MANUAL.slice(8, 13));
    expect(h.ran.at(-1)).toBe(`${ON}corepack pnpm --filter @hana-id/console run deploy`);
    expect(h.out).toContain('FAILED at console: exit 1');
    expect(h.out).toContain('Deployed by this run, on 6576104a9541: files, api, pages, email-issuer.');
    expect(h.out).toContain('May be partly deployed: console. Treat it as deployed when rolling back.');
    expect(h.out).toContain('The env is now on mixed commits: those on 6576104a9541, the rest on what they ran before (0db0232781b3).');
    expect(h.out).toContain('Or roll back these, newest first: console, email-issuer, pages, api, files, to 0db0232781b3');
    expect(h.out).toMatch(/^console\s+FAIL \(may be partly deployed\)/mu);
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev --from console');
    expect(h.out).toContain('"One-command deploy", "If it stops"');
    expect(h.out).toMatch(/^console-auth\s+not run$/mu);
    expect(h.out).toMatch(/FAILED: sandbox-dev at console: exit 1$/u);
  });

  it('after --only, resumes with the steps of --only still to run', async () => {
    const h = await harness([ENV, '--yes', '--only', 'api,pages,admin'], { respond: (c, s) => (s.includes('deploy:pages') ? { code: 1, output: '' } : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev --only pages,admin');
  });

  it('a failed check resumes from that check', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s.endsWith('--only watchdog --d1') ? { code: 1, output: 'FAIL: watchdog worker: unreadable\n1 failure(s)\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('FAILED at check-watchdog: FAIL: watchdog worker: unreadable');
    expect(h.out).toContain('--from check-watchdog');
    expect(h.out).toContain('The deploys finished; the check found a problem');
    expect(h.out).not.toContain('mixed commits');
  });

  it('a gen failure deploys nothing and says to run the same command again', async () => {
    const h = await harness([ENV, '--yes', '--skip-verify-check', "CI's run, Tech Lead's call"], { respond: (c, s) => (s.includes('@hana-id/console gen') ? { code: 1, output: 'Error: no console block\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(deploysOf(h.ran)).toEqual([]);
    expect(h.out).toContain('Nothing was deployed by this run. Fix the cause, then run the same command again:');
    expect(h.out).toContain(`  corepack pnpm deploy:env sandbox-dev --skip-verify-check 'CI'\\''s run, Tech Lead'\\''s call'`);
  });

  it('stops when the tree changed during gen, before the pre-flight reads anything', async () => {
    let gens = 0;
    const h = await harness([ENV, '--yes'], { git: { status: () => (gens >= 7 ? ' M apps/api/src/index.ts\n' : '') }, respond: (c, s) => (s.includes(' gen ') ? (gens++, undefined) : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('FAILED at tree-clean: the tree has uncommitted or untracked changes after gen');
    expect(h.ran.some((r) => PREFLIGHT.includes(r))).toBe(false);
  });

  it('Ctrl-C stops after the running command and reports where', async () => {
    const h = await harness([ENV, '--yes'], { interruptAfter: 17 });
    expect(h.code).toBe(1);
    expect(h.ran).toHaveLength(17);
    expect(h.out).toMatch(/FAILED at api: interrupted/u);
  });
});

describe('deploy:env: the checkout is checked before every deploy and check (M1 of PR 188\'s review)', () => {
  it('HEAD moving mid-run stops before the next deploy, and nothing is called OK', async () => {
    let deploys = 0;
    const h = await harness([ENV, '--yes'], { git: { head: () => (deploys >= 2 ? OTHER : HEAD) }, respond: (c, s) => (/ run deploy(?::pages)?$/u.test(s) ? (deploys++, undefined) : undefined) });
    expect(h.code).toBe(1);
    expect(deploysOf(h.ran)).toEqual(MANUAL.slice(8, 10));
    expect(h.out).toContain('FAILED at pages: before it started: HEAD is now 0db0232781b3, not the planned 6576104a9541: nothing more is deployed from it');
    expect(h.out).toContain('Deployed by this run, on 6576104a9541: files, api.');
    expect(h.out).not.toContain('May be partly deployed');
    expect(h.out).not.toMatch(/^OK: /mu);
  });

  it('a tree changed mid-run stops before the next check', async () => {
    let deploys = 0;
    const h = await harness([ENV, '--yes'], { git: { status: () => (deploys >= 10 ? '?? stray.txt\n' : '') }, respond: (c, s) => (/ run deploy(?::pages)?$/u.test(s) ? (deploys++, undefined) : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('FAILED at check: before it started: the tree has uncommitted or untracked changes now');
    expect(h.ran.some((r) => r.includes('deploy-check sandbox-dev --d1'))).toBe(false);
  });

  it('HEAD moving during the last check: FAILED, never OK for a commit other than the one checked', async () => {
    let near = 0; // the pre-flight's near-reviewed check, then the last step
    const h = await harness([ENV, '--yes'], { git: { head: () => (near >= 2 ? OTHER : HEAD) }, respond: (c, s) => (s.endsWith('--only near-reviewed') ? (near++, undefined) : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toMatch(/FAILED: sandbox-dev at check-near-reviewed: after the last step: HEAD is now 0db0232781b3/u);
    expect(h.out).not.toMatch(/^OK: /mu);
  });
});

describe('deploy:env: a deploy that fails partway (M2 of PR 188\'s review)', () => {
  it('a failed pages step: may be partly deployed (the vault may be live), and in the rollback list', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s.endsWith('run deploy:pages') ? { code: 1, output: 'wrote the vault; the sign-in pages failed\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('Deployed by this run, on 6576104a9541: files, api.');
    expect(h.out).toContain('May be partly deployed: pages (the vault may already be live, the sign-in pages not).');
    expect(h.out).toContain('Or roll back these, newest first: pages, api, files, to 0db0232781b3');
    expect(h.out).toMatch(/^pages\s+FAIL \(may be partly deployed\)/mu);
  });

  it('the first deploy failing: never "Nothing was deployed"', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s.endsWith('@hana-id/files run deploy') ? { code: 1, output: '' } : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).not.toContain('Nothing was deployed');
    expect(h.out).toContain('No deploy step of this run finished.');
    expect(h.out).toContain('May be partly deployed: files.');
    expect(h.out).toContain('Or roll back these, newest first: files, to 0db0232781b3');
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev --from files');
  });
});

describe('deploy:env: the deploys run on the terminal (H1 of PR 188\'s review)', () => {
  it('every deploy, and only the deploys, runs with the terminal', async () => {
    const h = await harness([ENV, '--yes']);
    expect(h.terminal).toEqual(MANUAL.slice(8, 18));
  });
});

describe('deploy:env: a deploy counts only with wrangler\'s "Current Version ID:" (PR 188\'s second review)', () => {
  it('a deploy whose output lacks it fails, even with exit 0 (a dashboard-change question answered "no")', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s.endsWith('@hana-id/demo run deploy') ? { code: 0, output: '? Would you like to continue? no\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('FAILED at demo: wrangler did not print "Current Version ID:", so it did not finish (a question answered "no", exit 0)');
    expect(h.out).toContain('May be partly deployed: demo.');
    expect(h.ran.at(-1)).toBe(`HANA_DEMO_ENV=sandbox-dev ${ON}corepack pnpm --filter @hana-id/demo run deploy`);
    expect(h.out).not.toMatch(/^OK: /mu);
  });

  it('"Aborting deploy" with exit 0 fails (the gradual-rollout question answered "no")', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s.includes('@hana-id/stamps run deploy') ? { code: 0, output: '✖ Aborting deploy...\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('FAILED at stamps: wrangler stopped the deploy: ✖ Aborting deploy... (exit 0)');
  });

  it('pages with only one of its two deploys finished fails as may be partly deployed', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s.endsWith('run deploy:pages') ? { code: 0, output: DONE_ONCE } : undefined) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('FAILED at pages: wrangler did not print "Current Version ID:" (1 of 2 deploys), so it did not finish them all');
    expect(h.out).toContain('May be partly deployed: pages (the vault may already be live, the sign-in pages not).');
  });

  it('without script(1) the output is unseen: the step passes on its exit status and the summary says a "no" can\'t be detected', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (/ run deploy(?::pages)?$/u.test(s) ? { code: 0, output: '', unseen: true } : undefined) });
    expect(h.code).toBe(0);
    expect(h.out).toMatch(/^files\s+pass \(output not read \(no script\(1\) here\)/mu);
    expect(h.out).toContain('!!! Not checked: files, api, pages, email-issuer, console, console-auth, admin, demo, stamps, watchdog ran without script(1)');
    expect(h.out).toContain('A wrangler question answered "no" there ends the deploy with exit 0 and shows here as pass');
  });

  it('judgeDeploy, as a function', () => {
    expect(judgeDeploy({ code: 0, output: DONE_ONCE }, 1)).toEqual({ ok: true });
    expect(judgeDeploy({ code: 0, output: DONE_ONCE + DONE_ONCE }, 2)).toEqual({ ok: true });
    expect(judgeDeploy({ code: 1, output: DONE_ONCE }, 1)).toEqual({ ok: false, why: 'exit 1' });
    expect(judgeDeploy({ code: 1, output: 'Deploy refused: x' }, 1).ok).toBe(false);
    expect(judgeDeploy({ code: 0, output: '', unseen: true }, 1)).toEqual({ ok: true, note: UNSEEN_NOTE });
    expect(judgeDeploy({ code: 0, output: `${DONE_ONCE}Aborting deploy...` }, 1).ok).toBe(false);
  });

  /** The manifest's API Worker: its triggers line must name it. */
  const API_WORKER = (JSON.parse(MANIFEST) as { cloudflare: { workerName: string } }).cloudflare.workerName;

  it('judgeApiDeploy: the API deploy must show exactly the one-minute trigger (D1141)', () => {
    const ok = { ok: true } as const;
    const judge = (output: string, base: Parameters<typeof judgeApiDeploy>[1] = ok, unseen = false) => judgeApiDeploy({ code: 0, output, ...(unseen ? { unseen } : {}) }, base, API_WORKER);
    const out = (crons: string[], places?: string[]) => apiDeployOutput({ worker: API_WORKER, crons, places });
    // wrangler 4.172.1's shape (wrangler-output.ts), with a custom domain or the workers.dev URL before the cron.
    expect(judge(out([API_CRON]))).toEqual(ok);
    expect(judge(out([API_CRON], ['https://hana-id-api-x.sub.workers.dev']))).toEqual(ok);
    // script(1)'s log, before plainText: carriage returns.
    expect(judge(out([API_CRON]).replace(/\n/gu, '\r\n'))).toEqual(ok);
    expect(judge(out([]))).toMatchObject({ ok: false, why: expect.stringContaining('it showed none') });
    expect(judge(out(['*/15 * * * *']))).toMatchObject({ ok: false, why: expect.stringContaining('"*/15 * * * *"') });
    expect(judge(out([API_CRON, '0 * * * *'])).ok).toBe(false);
    expect(judge(out([API_CRON, API_CRON])).ok).toBe(false);
    // An unread output can't be judged (said by the base verdict's note); a failed base stays failed.
    expect(judge('', { ok: true, note: UNSEEN_NOTE }, true)).toEqual({ ok: true, note: UNSEEN_NOTE });
    expect(judgeApiDeploy({ code: 1, output: out([API_CRON]) }, { ok: false, why: 'exit 1' }, API_WORKER)).toEqual({ ok: false, why: 'exit 1' });
  });

  it('judgeApiDeploy fails safe on any output it does not know (a wrangler that words its triggers differently)', () => {
    const ok = { ok: true } as const;
    const judge = (output: string) => judgeApiDeploy({ code: 0, output }, ok, API_WORKER);
    const good = apiDeployOutput({ worker: API_WORKER });
    const header = good.split('\n').find((l) => TRIGGERS_HEADER.test(l))!;
    const noBlock = { ok: false, why: expect.stringContaining(`did not print one "Deployed ${API_WORKER} triggers (… sec)" line`) };
    // No targets at all ("No targets deployed for …"): no trigger was set.
    expect(judge(apiDeployOutput({ worker: API_WORKER, places: [], crons: [] }))).toMatchObject(noBlock);
    // The header reworded, or its time in another format: the block isn't recognised, whatever follows.
    for (const other of [`Deployed ${API_WORKER} triggers`, `Deployed ${API_WORKER} triggers (804 ms)`, `Published ${API_WORKER} triggers (0.80 sec)`, `  ${header}`]) {
      expect(judge(good.replace(header, other)), other).toMatchObject(noBlock);
    }
    // Another Worker's triggers (the wrong config deployed), or a name that only starts the same.
    expect(judge(apiDeployOutput({ worker: 'hana-id-admin-sandbox-dev' }))).toMatchObject(noBlock);
    expect(judge(apiDeployOutput({ worker: `${API_WORKER}-old` }))).toMatchObject(noBlock);
    expect(judge(apiDeployOutput({ worker: API_WORKER.replace(/-/gu, '.') }))).toMatchObject(noBlock);
    // Two triggers lines: not one API deploy.
    expect(judge(good + good)).toMatchObject(noBlock);
    // The schedule's target reworded: the block lists no schedule, or a target names schedules or crons another way.
    for (const other of ['  cron: * * * * *', '  schedules: * * * * *', '  Schedule: * * * * *', '   schedule: * * * * *', '\tschedule: * * * * *', '  Cron trigger * * * * *', '  scheduled: * * * * *']) {
      expect(judge(good.replace('  schedule: * * * * *', other)), other).toMatchObject({ ok: false });
    }
    // A place whose host says "cron" or "schedule" is a place, not a schedule: a custom domain, a route, workers.dev.
    expect(judge(apiDeployOutput({ worker: API_WORKER, places: ['cron.example.com (custom domain)', 'schedules.example.com/* (zone name: schedules.example.com)', 'https://hana-cron.sub.workers.dev'] }))).toEqual(ok);
    // L2: the right schedule plus a target that names crons in other words.
    expect(judge(apiDeployOutput({ worker: API_WORKER, places: ['api.example.test (custom domain)', 'crons: 2'] }))).toMatchObject({ ok: false, why: expect.stringContaining('"crons: 2"') });
    // L1: a schedule line anywhere outside the block fails, even with the right block: after an unknown line that ends
    // the block, before the header, or in any case or indentation.
    const strays = [
      good.replace('Current Version ID', 'Something new\n  schedule: * * * * *\nCurrent Version ID'),
      `  schedule: * * * * *\n${good}`,
      `SCHEDULE: 0 * * * *\n${good}`,
      good.replace('Current Version ID', '\tSchedule: */15 * * * *\nCurrent Version ID'),
      `${good}\r  schedule: * * * * *`,
      `${good}\u2028  schedule: * * * * *`,
    ];
    for (const output of strays) expect(judge(output)).toMatchObject({ ok: false, why: expect.stringContaining('outside its triggers block') });
    // The targets as read: what follows the header up to the first line that isn't indented by two spaces.
    expect(deployedTargets(good, API_WORKER)?.targets).toEqual(['api.example.test (custom domain)', 'schedule: * * * * *']);
    expect(deployedTargets('Uploaded x (1.00 sec)\n', API_WORKER)).toBeNull();
  });
});

describe('deploy:env --strict: the strict rehearsal (D1094)', () => {
  /** MANUAL with --strict: each deploy gets `--strict` (the pages their strict twin); nothing else changes. */
  const STRICT_MANUAL = MANUAL.map((c) => (c.endsWith(' run deploy:pages') ? `${c}:strict` : / run deploy$/u.test(c) ? `${c} --strict` : c));
  /** What wrangler 4.172.1 prints when --strict stops a deploy (piped), after the wrapper's line naming the Worker. */
  const stopped = (worker: string | null, warning: string) =>
    `Build 6576104a9541 (HEAD ${HEAD})\n${worker ? `${strictDeployLine(worker)}\n` : ''}▲ [WARNING] ${warning}\n\n✘ [ERROR] Aborting the upload operation because of conflicts. To override and upload anyway, remove the \`--strict\` flag\n`;
  const SCRIPT_API = 'You are about to upload a Worker that was last updated via the script API.\nEdits that have been made via the script API will be overridden by your local code and config.';
  const strictOutput = (c: Cmd): RunResult | undefined => {
    const s = c.argv.join(' ');
    const done = 'Current Version ID: 0b6f2c1e-0000-4000-8000-000000000000\n';
    if (s.endsWith('run deploy:pages:strict')) return { code: 0, output: done + done };
    if (s.endsWith('@hana-id/api run deploy --strict')) return { code: 0, output: apiDeployOutput() };
    if (/ run deploy --strict$/u.test(s)) return { code: 0, output: done };
    return undefined;
  };

  it('without --strict nothing changes: the same commands, all deploys on the terminal, no strict line, no --strict flag', async () => {
    const h = await harness([ENV, '--yes']);
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([...MANUAL.slice(0, 8), ...PREFLIGHT, ...MANUAL.slice(8)]);
    expect(h.terminal).toEqual(MANUAL.slice(8, 18));
    expect(h.ran.join('\n')).not.toMatch(/strict/u);
    expect(h.out).not.toMatch(/strict/iu);
    expect(h.out).toContain('\nSteps (in order; a step stops the run when it fails; deploys run on the terminal):');
    expect(h.events[0]).toMatchObject({ type: 'run-started', flags: ['--yes'] });
    // wrangler's strict text in a run without --strict is judged as before: by its exit status.
    const f = await harness([ENV, '--yes'], { respond: (c, s) => (s.endsWith('@hana-id/files run deploy') ? { code: 1, output: stopped('hana-id-files-sandbox-dev', SCRIPT_API) } : undefined) });
    expect(f.out).toContain('FAILED at files: exit 1');
    expect(f.out).toMatch(/^files\s+FAIL \(may be partly deployed\)/mu);
    expect(f.out).toContain('  corepack pnpm deploy:env sandbox-dev --from files\n');
  });

  /** The reads before each strict deploy, by step (rolloutReads): each Worker's deployment, on the step's account. */
  const status = (dir: string, ...args: string[]) => [`${ON}corepack pnpm --dir ${dir} exec wrangler deployments status --json`, ...args].join(' ');
  const READS: Record<(typeof DEPLOY_STEPS)[number], string[]> = {
    files: [status('apps/files')],
    api: [status('apps/api')],
    pages: [status('apps/api', '-c', 'wrangler.vault.jsonc'), status('apps/api', '-c', 'wrangler.auth.jsonc')],
    'email-issuer': [status('apps/email-issuer')],
    console: [status('apps/console')],
    'console-auth': [status('apps/console-auth')],
    admin: [status('apps/admin')],
    demo: [status('apps/api', '--name', 'hana-id-demo-sandbox-dev')],
    stamps: [status('apps/api', '--name', 'hana-id-stamps-sandbox-dev')],
    watchdog: [status('apps/watchdog')],
  };

  it('passes --strict to every Worker deploy (the pages through deploy:pages:strict), runs them piped, each after its deployment read, and says what that means', async () => {
    const h = await harness([ENV, '--yes', '--strict'], { respond: strictOutput });
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([...STRICT_MANUAL.slice(0, 8), ...PREFLIGHT, ...DEPLOY_STEPS.flatMap((id, i) => [...READS[id], STRICT_MANUAL[8 + i]!]), ...STRICT_MANUAL.slice(18)]);
    expect(deploysOf(h.ran.map((r) => r.replace(/:strict$| --strict$/u, '')))).toHaveLength(10);
    expect(h.terminal).toEqual([]);
    expect(h.out).toContain(STRICT_PLAN_LINES.join('\n'));
    expect(h.out).toContain('deploys run without a terminal, with --strict):');
    expect(h.out).toMatch(/OK: every piece of sandbox-dev runs 6576104a9541$/u);
    expect(h.events[0]).toMatchObject({ type: 'run-started', flags: ['--yes', '--strict'] });
  });

  it('a strict stop: the plain message naming the Worker, why, nothing uploaded, and the resume without --strict', async () => {
    const h = await harness([ENV, '--yes', '--strict'], { respond: (c, s) => (s.endsWith('@hana-id/api run deploy --strict') ? { code: 1, output: stopped('hana-id-api-sandbox-dev', SCRIPT_API) } : strictOutput(c)) });
    expect(h.code).toBe(1);
    const why = 'wrangler stopped this step because of a change made outside our deploy (strict mode). Nothing was uploaded for hana-id-api-sandbox-dev.';
    expect(strictStopWhy('hana-id-api-sandbox-dev')).toBe(why);
    expect(h.out).toContain(`FAILED at api: ${why}`);
    expect(h.out).toContain('What wrangler found: it was last updated through the script API, not by wrangler deploy.');
    expect(h.out).toMatch(/^api\s+FAIL \(strict mode: nothing uploaded\)/mu);
    expect(h.out).toContain('Deployed by this run, on 6576104a9541: files.');
    expect(h.out).not.toContain('May be partly deployed');
    expect(h.out).toContain('Or roll back these, newest first: files, to 0db0232781b3');
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev --from api\n');
    expect(h.out).toMatch(/^pages\s+not run$/mu);
    expect(h.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'fail', failedAt: 'api', resume: 'corepack pnpm deploy:env sandbox-dev --from api', partly: null });
  });

  it('pages stopped at its second Worker: the vault went out (may be partly deployed), the sign-in Worker named', async () => {
    const out = `${strictDeployLine('hana-id-vault-sandbox-dev')}\nCurrent Version ID: 0b6f2c1e-0000-4000-8000-000000000000\n${stopped('hana-id-auth-sandbox-dev', 'The local configuration being used (generated from your local configuration file) differs from the remote configuration of your Worker set via the Cloudflare Dashboard:')}`;
    const h = await harness([ENV, '--yes', '--strict', '--only', 'pages,admin'], { respond: (c, s) => (s.endsWith('deploy:pages:strict') ? { code: 1, output: out } : strictOutput(c)) });
    expect(h.code).toBe(1);
    expect(h.out).toContain('FAILED at pages: wrangler stopped this step because of a change made outside our deploy (strict mode). Nothing was uploaded for hana-id-auth-sandbox-dev.');
    expect(h.out).toContain('What wrangler found: it was last changed in the Cloudflare dashboard, and its settings there differ from this deploy.');
    expect(h.out).toContain('May be partly deployed: pages (the vault may already be live, the sign-in pages not).');
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev --only pages,admin\n');
  });

  it('demo and stamps run wrangler directly: the stop names the step\'s Worker', async () => {
    const h = await harness([ENV, '--yes', '--strict', '--from', 'demo'], { respond: (c, s) => (s.includes('@hana-id/demo run deploy --strict') ? { code: 1, output: stopped(null, 'Binding "X" conflicts with an existing remote secret. This deployment will replace the remote secret with your binding.') } : strictOutput(c)) });
    expect(h.out).toContain('Nothing was uploaded for the demo Worker.');
    expect(h.out).toContain('What wrangler found: a variable or binding of this deploy has the name of one of its secrets.');
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev --from demo\n');
  });

  it('any other failure in a strict run resumes with --strict', async () => {
    const d = await harness([ENV, '--yes', '--strict'], { respond: (c, s) => (s.endsWith('@hana-id/console run deploy --strict') ? { code: 1, output: 'boom\n' } : strictOutput(c)) });
    expect(d.out).toContain('FAILED at console: exit 1');
    expect(d.out).toMatch(/^console\s+FAIL \(may be partly deployed\)/mu);
    expect(d.out).toContain('  corepack pnpm deploy:env sandbox-dev --from console --strict\n');
    const g = await harness([ENV, '--yes', '--strict', '--skip-verify-check', 'rehearsal'], { respond: (c, s) => (s.includes('@hana-id/console gen') ? { code: 1, output: 'Error\n' } : strictOutput(c)) });
    expect(g.out).toContain('  corepack pnpm deploy:env sandbox-dev --skip-verify-check rehearsal --strict\n');
    const dry = await harness([ENV, '--dry-run', '--strict']);
    expect(dry.code).toBe(0);
    expect(dry.ran).toEqual([]);
    expect(dry.out).toContain(`${ON}corepack pnpm --filter @hana-id/api run deploy:pages:strict`);
  });

  it('refused before anything runs with HANA_DEMO_ORIGIN or HANA_STAMPS_ORIGIN set (PR 452\'s security review); without --strict they stay allowed', async () => {
    for (const k of ['HANA_DEMO_ORIGIN', 'HANA_STAMPS_ORIGIN']) {
      const h = await harness([ENV, '--yes', '--strict'], { env: { [k]: 'https://demo.example.com' } });
      expect(h.code, k).toBe(1);
      expect(h.ran, k).toEqual([]);
      expect(h.out, k).toContain(`REFUSED: --strict with ${k} set: that site would go on a custom domain, which wrangler would take over from another Worker without asking. Unset ${k}, or run without --strict`);
      expect(h.out, k).toContain('Nothing was run.');
      const plain = await harness([ENV, '--yes'], { env: { [k]: 'https://demo.example.com' } });
      expect(plain.code, k).toBe(0);
    }
    const dry = await harness([ENV, '--dry-run', '--strict'], { env: { HANA_DEMO_ORIGIN: 'https://demo.example.com' } });
    expect(dry.code).toBe(1);
    expect(dry.out).toContain('Dry run: a real run would refuse.');
  });

  it('strictRefusals: a Worker address off workers.dev, and an env that is not sandbox*', () => {
    const m = parseManifest(ENV, MANIFEST);
    expect(strictRefusals(ENV, m, {})).toEqual([]);
    expect(strictOrigins(m).map(([k]) => k)).toEqual(['apiUrl', 'vaultOrigin', 'authOrigin', 'emailIssuer.url', 'console.origin', 'console.authOrigin', 'files.origin', 'admin.origin', 'watchdog.url']);
    // sandbox-dev today: every address the Worker steps deploy to is on workers.dev.
    for (const [k, v] of strictOrigins(m)) if (v !== undefined) expect(new URL(v).hostname, k).toMatch(/\.workers\.dev$/u);
    for (const [field, set] of [
      ['apiUrl', (x: typeof m) => ({ ...x, apiUrl: 'https://api.id-dev.example.com' })],
      ['authOrigin', (x: typeof m) => ({ ...x, authOrigin: 'https://auth.id-dev.example.com' })],
      ['files.origin', (x: typeof m) => ({ ...x, files: { ...x.files!, origin: 'https://files.id-dev.example.com' } })],
      ['watchdog.url', (x: typeof m) => ({ ...x, watchdog: { ...x.watchdog!, url: 'https://status.id-dev.example.com' } })],
    ] as const) {
      const r = strictRefusals(ENV, set(m) as typeof m, {});
      expect(r, field).toHaveLength(1);
      expect(r[0], field).toMatch(new RegExp(`^--strict with a Worker on a custom domain \\(${field.replace('.', '\\.')} https://`, 'u'));
      expect(r[0], field).toContain('Run it without --strict');
    }
    expect(strictRefusals('testnet-prod', m, {})).toEqual(['--strict is for the strict rehearsal on a sandbox* env only; testnet-prod is not one. Run it without --strict']);
    expect(strictRefusals('testnet-prod', null, { HANA_STAMPS_ORIGIN: 'x' })).toHaveLength(2);
  });

  const twoVersions = deployment([
    { version_id: '0b6f2c1e-0000-4000-8000-000000000000', percentage: 60 },
    { version_id: '1c7a3d2f-0000-4000-8000-000000000000', percentage: 40 },
  ]);

  it('a gradual rollout stops its step before the upload: nothing uploaded, the reason, and the resume in the terminal (no --strict)', async () => {
    const h = await harness([ENV, '--yes', '--strict'], { respond: (c, s) => (s === READS.api[0] ? { code: 0, output: twoVersions } : strictOutput(c)) });
    expect(h.code).toBe(1);
    // The API's deploy never ran, nor anything after it; files went out before.
    expect(h.ran).toContain(STRICT_MANUAL[8]);
    expect(h.ran).not.toContain(STRICT_MANUAL[9]);
    expect(h.ran.at(-1)).toBe(READS.api[0]);
    const why = 'the check before the upload stopped this step (strict mode). Nothing was uploaded for hana-id-api-sandbox-dev.';
    expect(rolloutStopWhy('hana-id-api-sandbox-dev')).toBe(why);
    expect(h.out).toContain(`FAILED at api: ${why}`);
    expect(h.out).toContain('What wrangler found: a gradual rollout is in progress: 2 versions share its traffic (60%, 40%). Finish it or roll it back in the dashboard first.');
    expect(h.out).toMatch(/^api\s+FAIL \(strict mode: nothing uploaded\)/mu);
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev --from api\n');
    expect(h.events.at(-1)).toMatchObject({ type: 'run-ended', verdict: 'fail', failedAt: 'api', resume: 'corepack pnpm deploy:env sandbox-dev --from api', partly: null, stop: { worker: 'hana-id-api-sandbox-dev', reason: expect.stringContaining('gradual rollout') } });
  });

  it('pages: both Workers are read before either uploads; a rollout on the sign-in Worker uploads neither', async () => {
    const h = await harness([ENV, '--yes', '--strict', '--only', 'pages'], { respond: (c, s) => (s === READS.pages[1] ? { code: 0, output: twoVersions } : strictOutput(c)) });
    expect(h.code).toBe(1);
    expect(h.ran.filter((r) => r.includes('deploy:pages'))).toEqual([]);
    expect(h.ran.filter((r) => r.includes('deployments status'))).toEqual(READS.pages);
    expect(h.out).toContain('FAILED at pages: the check before the upload stopped this step (strict mode). Nothing was uploaded for the sign-in Worker.');
    expect(h.out).not.toContain('May be partly deployed');
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev --only pages\n');
  });

  it('a deployment that cannot be read stops the step too (a Worker never deployed, the login), nothing uploaded', async () => {
    const h = await harness([ENV, '--yes', '--strict', '--only', 'watchdog'], { respond: (c, s) => (s === READS.watchdog[0] ? { code: 1, output: '✘ [ERROR] The Worker hana-id-watchdog-sandbox-dev has no deployments.\n' } : strictOutput(c)) });
    expect(h.code).toBe(1);
    expect(h.ran.some((r) => r.includes('@hana-id/watchdog run deploy'))).toBe(false);
    expect(h.out).toContain('What wrangler found: its deployments could not be read (wrangler deployments status, exit 1)');
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev --only watchdog\n');
  });

  it('judgeRollout, as a function', () => {
    const w = 'the files Worker';
    expect(judgeRollout({ code: 0, output: ONE_VERSION }, w)).toEqual({ ok: true, note: 'one version at 100%' });
    // pnpm's or wrangler's lines around the JSON don't matter.
    expect(judgeRollout({ code: 0, output: `> wrangler\n${ONE_VERSION}done\n` }, w)).toMatchObject({ ok: true });
    for (const [output, reason] of [
      [twoVersions, 'a gradual rollout is in progress: 2 versions'],
      [deployment([{ version_id: 'a', percentage: 50 }]), 'serves 50% of its traffic'],
      [deployment([]), 'printed something unexpected'],
      ['{"versions": "x"}', 'printed something unexpected'],
      ['not json', 'printed something unexpected'],
      ['{ broken', 'printed something unexpected'],
    ] as const) {
      const v = judgeRollout({ code: 0, output }, w);
      expect(v, output).toMatchObject({ ok: false, why: rolloutStopWhy(w), strict: { worker: w, partly: false, reason: expect.stringContaining(reason) } });
    }
    expect(judgeRollout({ code: 127, output: '' }, w)).toMatchObject({ ok: false, strict: { reason: expect.stringContaining('exit 127') } });
  });

  it('every deploy step has its rollout read under --strict; a deploy step without one is a bug, thrown', () => {
    const m = parseManifest(ENV, MANIFEST);
    for (const id of DEPLOY_STEPS) expect(strictReads(m, id, {}).length, id).toBeGreaterThan(0);
    expect(() => strictReads(m, 'a-new-worker', {})).toThrow('deploy:env --strict: the deploy step a-new-worker has no rollout read (rolloutReads), so a gradual rollout could be replaced without a question');
  });

  it('ADDRESS_FIELDS covers every address strictRefusals checks (strictOrigins)', () => {
    const m = parseManifest(ENV, MANIFEST);
    for (const [field] of strictOrigins(m)) expect(ADDRESS_FIELDS, field).toContain(field);
  });

  it("a rollout read's step log keeps only its versions: no author email; other output masked", async () => {
    expect(rolloutLogText({ code: 0, output: ONE_VERSION })).toBe('{"versions":[{"version_id":"0b6f2c1e-0000-4000-8000-000000000000","percentage":100}]}\n');
    expect(rolloutLogText({ code: 1, output: '✘ [ERROR] Authentication error for dev@example.com\n' })).toBe('✘ [ERROR] Authentication error for [email]\n(exit 1)\n');
    const logDir = testTempDir('deploy-env-rollout-');
    const h = await harness([ENV, '--yes', '--strict', '--only', 'files'], { logDir: () => logDir, respond: (c) => strictOutput(c) });
    expect(h.code, h.out).toBe(0);
    const logs = readdirSync(logDir).filter((f) => f.endsWith('-files.log'));
    expect(logs).toHaveLength(1);
    const text = readFileSync(join(logDir, logs[0]!), 'utf8');
    expect(text).toContain('wrangler deployments status --json');
    expect(text).toContain('"percentage":100');
    expect(text).not.toContain('dev@example.com');
    expect(text).not.toContain('author_email');
  });

  it("rolloutReads: the demo's and stamps' Worker names are their gen-wrangler's; nothing for a step that deploys nothing", async () => {
    const { demoWorkerName } = await import('../../apps/demo/scripts/gen-wrangler.ts');
    const { stampsWorkerName } = await import('../../apps/stamps/scripts/gen-wrangler.ts');
    expect(demoWorker(ENV)).toBe(demoWorkerName(ENV));
    expect(stampsWorker(ENV)).toBe(stampsWorkerName(ENV));
    const m = parseManifest(ENV, MANIFEST);
    expect(rolloutReads(m, 'check', {})).toEqual([]);
    expect(rolloutReads(m, 'watchdog', { CLOUDFLARE_ACCOUNT_ID: 'x' })[0]!.cmd.env).toEqual({ WRANGLER_SEND_METRICS: 'false', CI: '1', CLOUDFLARE_ACCOUNT_ID: 'x' });
    // Without --strict no step has reads.
    const h = await harness([ENV, '--yes']);
    expect(h.ran.filter((r) => r.includes('deployments status'))).toEqual([]);
  });

  it("a Worker's web address or name changed since the last deploy tag: refused before anything runs (a custom domain new to a Worker)", async () => {
    const raw = JSON.parse(MANIFEST) as { console: Record<string, unknown>; files: Record<string, unknown> };
    for (const [what, before] of [
      ['console.origin', JSON.stringify({ ...raw, console: { ...raw.console, origin: 'https://console-old.tingtc.workers.dev' } })],
      ['files.workerName', JSON.stringify({ ...raw, files: { ...raw.files, workerName: 'hana-id-files-old' } })],
    ] as const) {
      const h = await harness([ENV, '--yes', '--strict'], { git: { shown: before } });
      expect(h.code, what).toBe(1);
      expect(h.ran, what).toEqual([]);
      expect(h.out, what).toMatch(new RegExp(`REFUSED: a Worker's web address or name changed since sandbox-dev-2026-12-02 \\(\\S+ → \\S+, ${what.replace('.', '\\.')}\\)`, 'u'));
      expect(h.out, what).toContain("wrangler may ask to take a custom domain over, and without a terminal it would say yes: deploy from your terminal, where wrangler asks: corepack pnpm deploy:env sandbox-dev");
      // Without --strict wrangler asks on the terminal: not refused.
      expect((await harness([ENV, '--yes'], { git: { shown: before } })).code, what).toBe(0);
    }
    const none = await harness([ENV, '--yes', '--strict', '--from', 'admin'], { git: { listed: [] } });
    expect(none.code).toBe(1);
    expect(none.out).toContain("REFUSED: there is no earlier sandbox-dev deploy tag to compare the Workers' web addresses with, so a custom domain new to a Worker can't be ruled out: deploy from your terminal, where wrangler asks: corepack pnpm deploy:env sandbox-dev --from admin");
    const unread = await harness([ENV, '--yes', '--strict'], { git: { shown: null } });
    expect(unread.out).toContain('REFUSED: envs/sandbox-dev.json could not be read at sandbox-dev-2026-12-02');
    // The same addresses: no refusal, and the comparison is of the raw files (key order and other fields don't count).
    const g = fakeGit();
    const reordered = JSON.stringify({ ...raw, rpc: 'https://other.example' });
    expect(addressRefusals({ git: g, env: ENV, head: HEAD, manifestText: reordered, then: 'x' })).toEqual([]);
  });

  it('judgeStrictDeploy, as a function', () => {
    const fb = 'the files Worker';
    expect(judgeStrictDeploy({ code: 0, output: DONE_ONCE }, 1, fb)).toEqual({ ok: true });
    expect(judgeStrictDeploy({ code: 1, output: 'boom' }, 1, fb)).toEqual({ ok: false, why: 'exit 1' });
    expect(judgeStrictDeploy({ code: 1, output: `Deploy refused: x\n${stopped(null, SCRIPT_API)}` }, 1, fb)).toMatchObject({ ok: false, why: 'refused: Deploy refused: x' });
    expect(judgeStrictDeploy({ code: 1, output: stopped('w', SCRIPT_API) }, 1, fb)).toEqual({ ok: false, why: strictStopWhy('w'), strict: { worker: 'w', reason: 'it was last updated through the script API, not by wrangler deploy', partly: false } });
    const workflow = judgeStrictDeploy({ code: 1, output: stopped(null, 'The following workflow(s) already exist and belong to different workers:') }, 1, fb);
    expect(workflow).toMatchObject({ ok: false, why: strictStopWhy(fb), strict: { reason: 'a Workflow of this deploy belongs to another Worker' } });
    expect(judgeStrictDeploy({ code: 1, output: stopped(null, 'something new') }, 1, fb)).toMatchObject({ strict: { reason: expect.stringContaining('step\'s log') } });
  });

  it("wrangler 4.172.1, the version every app pins, has deploy's --strict and prints the texts this judge reads", () => {
    const pkg = createRequire(join(repoRoot, 'apps', 'api', 'package.json')).resolve('wrangler/package.json');
    expect((JSON.parse(readFileSync(pkg, 'utf8')) as { version: string }).version).toBe('4.172.1');
    const cli = readFileSync(join(pkg, '..', 'wrangler-dist', 'cli.js'), 'utf8');
    expect(cli).toContain('Enables strict mode, which prevents uploads when there are conflicting remote changes.');
    expect(cli).toContain('Aborting the upload operation because of conflicts. To override and upload anyway, remove the `--strict` flag');
    // Strict stops only without a terminal: on one, the same function asks instead.
    expect(cli).toMatch(/if \(nonInteractive && strictMode\) return async \(\) => \{/u);
    for (const text of ['set via the Cloudflare Dashboard', 'last updated via the script API', 'existing remote secret', 'already exist and belong to different workers']) expect(cli, text).toContain(text);
  });

  it("wrangler 4.172.1 prints the API's triggers as judgeApiDeploy reads them (and as wrangler-output.ts builds them)", () => {
    const pkg = createRequire(join(repoRoot, 'apps', 'api', 'package.json')).resolve('wrangler/package.json');
    const cli = readFileSync(join(pkg, '..', 'wrangler-dist', 'cli.js'), 'utf8');
    const why = 'wrangler prints its deploy triggers differently: re-check judgeApiDeploy (scripts/lib/deploy-env.ts) and wrangler-output.ts against a real API deploy';
    // The header, then each target on a line of its own after " " (logger.log joins with util.format: two spaces).
    const log = String.raw`logger(?:\$\d+)?\.log`;
    expect(cli, why).toMatch(new RegExp(String.raw`${log}\(\x60Deployed \$\{workerName\} triggers\x60, formatTime\(\w+\)\);\s*for \(const (\w+) of targets\) ${log}\(" ", \1\);`, 'u'));
    expect(cli, why).toMatch(/function formatTime\((\w+)\) \{\s*return `\(\$\{\(\1 \/ 1e3\)\.toFixed\(2\)\} sec\)`;/u);
    // A cron's target, after the PUT that replaces the Worker's schedules; a failed PUT lists none.
    expect(cli, why).toMatch(/fetchResult(?:\$\d+)?\(\w+, `\$\{\w+\}\/schedules`, \{\s*(?:\/\/ Note: PUT will override previous schedules on this script\.\s*)?method: "PUT",\s*body: JSON\.stringify\(crons\.map\(\((\w+)\) => \(\{ (?:cron: )?\1 \}\)\)\)/u);
    expect(cli, why).toMatch(/targets: crons\.map\(\((\w+)\) => `schedule: \$\{\1\}`\)/u);
    expect(cli, why).toMatch(/\(error\w*\) => \(\{\s*category: "Cron schedules",\s*targets: \[\],\s*error\w*\s*\}\)/u);
    // Only workers.dev targets get a prefix: a schedule's line is printed as built.
    expect(cli, why).toContain('(target) => (target.endsWith("workers.dev") ? "https://" : "") + target');
    expect(cli, why).toMatch(new RegExp(String.raw`${log}\("No targets deployed for", workerName, formatTime\(deployMs\)\);`, 'u'));
  });

  it('wrangler 4.172.1 prints the other texts deploy:env judges by (a completed deploy, a declined rollout, a D1 list)', () => {
    const pkg = createRequire(join(repoRoot, 'apps', 'api', 'package.json')).resolve('wrangler/package.json');
    const cli = readFileSync(join(pkg, '..', 'wrangler-dist', 'cli.js'), 'utf8');
    // DEPLOY_DONE, DEPLOY_ABORTED.
    expect(cli).toMatch(/\.log\("Current Version ID:", versionId\)/u);
    expect(cli).toContain('cancel("Aborting deploy...")');
    // pendingMigrations (deploy-check, judgeD1List).
    expect(cli).toContain('.log("✅ No migrations to apply!")');
    expect(cli).toContain('.log("Migrations to be applied:")');
    // Without a terminal its questions answer themselves "yes" (why the deploy steps get one).
    expect(cli).toMatch(/async function confirm\(text, \{ defaultValue = true, fallbackValue = true \} = \{\}\) \{\n\s*if \(isNonInteractiveOrCI\(\)\) \{/u);
    // workerNotFound (cloudflare-account): `secret list`'s words for a Worker the account doesn't have.
    expect(cli).toContain('`Worker "${scriptName}"${args.env ? ` (env: ${args.env})` : ""} not found.');
  });
});

describe('deploy:env: known refusal texts fail a step whatever its exit status', () => {
  it.each([
    ['the deploy wrapper', `${ON}corepack pnpm --filter @hana-id/api run deploy`, { code: 0, output: 'Deploy refused: hana-id-sandbox-dev lacks 0036_x.sql: this code reads what they create.\n' }, 'FAILED at api: refused: Deploy refused: hana-id-sandbox-dev lacks 0036_x.sql'],
    // The gens' own lines (@hana-id/env/gen-report, which every gen prints from: see "the gens print from gen-report").
    ['a gen placeholder', `${ON}corepack pnpm --filter @hana-id/console gen ${ENV}`, { code: 0, output: `wrote apps/console/wrangler.jsonc (env sandbox-dev, worker w${LOCAL_D1_PLACEHOLDER}; served on x)\n` }, 'FAILED at gen-console: gen said: wrote apps/console/wrangler.jsonc'],
    ['usage capture off', `${ON}corepack pnpm --filter @hana-id/api gen ${ENV}`, { code: 0, output: `wrote x\n${usageCaptureLine(null)}\n` }, 'FAILED at gen-api: gen said: usage capture: off'],
    ['the admin feed off', `${ON}corepack pnpm --filter @hana-id/admin gen ${ENV}`, { code: 0, output: `wrote x\n${adminFeedLine(null)}\n` }, 'FAILED at gen-admin: gen said: feed and watcher: off'],
    ['the admin gen without its line', `${ON}corepack pnpm --filter @hana-id/admin gen ${ENV}`, { code: 0, output: 'wrote x\n' }, 'FAILED at gen-admin: the admin gen did not print "feed and watcher: on"'],
    ['the rehearsal database', `${ON}corepack pnpm --filter @hana-id/api gen ${ENV}`, { code: 0, output: `${rehearsalLine(ENV, 'r')}\n${usageCaptureLine('x')}\n` }, 'FAILED at gen-api: gen said: The D1 binding points at the rehearsal database'],
    ['a check\'s FAIL line', `${ON}corepack pnpm --filter @hana-id/scripts run deploy-check ${ENV} --d1`, { code: 0, output: 'FAIL: api: runs 0db0232781b3\n' }, 'FAILED at check: FAIL: api: runs 0db0232781b3'],
  ])('%s', async (_, at, result, message) => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s === at ? result : undefined) });
    expect(h.code).toBe(1);
    expect(h.ran.at(-1)).toBe(at);
    expect(h.out).toContain(message);
  });

  it('the patterns, as functions', () => {
    expect(judgeCommand({ code: 0, output: 'ok' }, 'deploy')).toEqual({ ok: true });
    expect(judgeCommand({ code: 2, output: '' }, 'deploy')).toEqual({ ok: false, why: 'exit 2' });
    expect(judgeCommand({ code: 1, output: 'Deploy refused: no wrangler config here' }, 'deploy')).toEqual({ ok: false, why: 'refused: Deploy refused: no wrangler config here' });
    // "placeholder" and ": off" count only in a gen's output (a build's output may say either harmlessly).
    expect(judgeCommand({ code: 0, output: 'asset placeholder.svg\nmode: off' }, 'deploy')).toEqual({ ok: true });
    expect(ADMIN_FEED_ON.test(adminFeedLine('x'))).toBe(true);
    expect(ADMIN_FEED_ON.test(adminFeedLine(null))).toBe(false);
    expect(judgeCommand({ code: 130, output: '' }, 'deploy')).toEqual({ ok: false, why: 'interrupted (exit 130, Ctrl-C)' });
    // Without a usage ledger, a ledger binding off is expected (L2 of PR 188's review); a placeholder never is.
    expect(judgeCommand({ code: 0, output: usageCaptureLine(null) }, 'gen', { ledger: false })).toEqual({ ok: true });
    expect(judgeAdminGen({ code: 0, output: `wrote x\n${adminFeedLine(null)}` }, { ledger: false })).toEqual({ ok: true });
    expect(judgeCommand({ code: 0, output: `wrote x${LOCAL_D1_PLACEHOLDER})` }, 'gen', { ledger: false }).ok).toBe(false);
  });

  it('the gens print from gen-report: none keeps its own copy of a line deploy:env reads', () => {
    for (const app of GEN_APPS) {
      const path = join(repoRoot, 'apps', app, 'scripts', 'gen-wrangler.ts');
      if (!existsSync(path)) continue; // files, console-auth: no D1 and no ledger binding
      const src = readFileSync(path, 'utf8');
      for (const copy of ['local D1 placeholder id', 'usage capture: o', 'feed and watcher: o', 'binding points at the rehearsal']) expect(src, `${app}: "${copy}"`).not.toContain(copy);
    }
    expect(readFileSync(join(repoRoot, 'apps', 'api', 'scripts', 'gen-wrangler.ts'), 'utf8')).toMatch(/import \{ LOCAL_D1_PLACEHOLDER, rehearsalLine, usageCaptureLine \} from '@hana-id\/env\/gen-report'/u);
    expect(readFileSync(join(repoRoot, 'apps', 'admin', 'scripts', 'gen-wrangler.ts'), 'utf8')).toContain('console.log(adminFeedLine(adminHyperdriveId));');
  });

  it('an env without a usage ledger: the API gen\'s "usage capture: off" passes, and the ledger list is skipped', async () => {
    // The schema sets the ledger together with the other dashboard blocks (console, files, admin, email): all go.
    const m = JSON.parse(MANIFEST) as Record<string, unknown>;
    for (const k of ['console', 'files', 'admin', 'usage', 'email', 'ownerGrantDelayMs']) delete m[k];
    const h = await harness([ENV, '--yes'], { manifest: JSON.stringify(m), respond: (c, s) => (s.includes('@hana-id/api gen') ? { code: 0, output: `wrote x\n${usageCaptureLine(null)}\n` } : undefined) });
    expect(h.out).not.toContain('REFUSED');
    expect(h.code).toBe(0);
    expect(h.ran).toContain(`${ON}corepack pnpm --filter @hana-id/api gen ${ENV}`);
    expect(h.ran.some((r) => r.includes('usage-migrate'))).toBe(false);
  });
});

describe('deploy:env: pending migrations and reviewed contracts stop it before the first deploy', () => {
  it('a D1 that lacks a migration of this checkout: nothing deployed, which, and the runbook', async () => {
    const h = await harness([ENV, '--yes'], {
      respond: (c, s) => (s.includes('migrations list hana-id-console-sandbox-dev') ? { code: 0, output: 'Migrations to be applied:\n│ 0008_new_thing.sql │\n' } : undefined),
    });
    expect(h.code).toBe(1);
    expect(deploysOf(h.ran)).toEqual([]);
    expect(h.out).toContain('FAILED at migrations-console: hana-id-console-sandbox-dev lacks 1 migration(s) of this checkout: 0008_new_thing.sql');
    expect(h.out).toContain('Nothing was deployed: migrations are manual by design.');
    expect(h.out).toContain('"Migrations: apply from the deployed commit"');
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev\n');
  });

  it('after --from, the command to run again keeps --from', async () => {
    const h = await harness([ENV, '--yes', '--from', 'admin'], { respond: (c, s) => (s.includes('usage-migrate') ? { code: 0, output: 'pending on sandbox-dev: 0012_x.sql (run again with --yes to apply)\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(deploysOf(h.ran)).toEqual([]);
    expect(h.out).toContain('Nothing was deployed: migrations are manual by design.');
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev --from admin\n');
  });

  it('the Neon ledger lacking one', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s.includes('usage-migrate') ? { code: 0, output: 'pending on sandbox-dev: 0012_x.sql (run again with --yes to apply)\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(deploysOf(h.ran)).toEqual([]);
    expect(h.out).toContain('the Neon usage ledger lacks 1 migration(s) of this checkout: 0012_x.sql');
    expect(h.out).toContain('migrations are manual by design');
  });

  it('a reviewed NEAR contract out of place (deploy-check --only near-reviewed fails)', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s === PREFLIGHT[6] ? { code: 1, output: 'FAIL: stamps: 1 access key\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(deploysOf(h.ran)).toEqual([]);
    expect(h.out).toContain('FAILED at reviewed-near-before: FAIL: stamps: 1 access key');
  });

  it('a migrations list it can\'t read stops it too', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s === PREFLIGHT[1] ? { code: 1, output: 'Not logged in\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(deploysOf(h.ran)).toEqual([]);
    expect(h.out).toContain('wrangler d1 migrations list hana-id-sandbox-dev --remote failed (exit 1)');
  });

  it('the rollback point is information only: an env not on one commit still deploys', async () => {
    const h = await harness([ENV, '--yes'], { respond: (c, s) => (s.includes('--skip-head') ? { code: 1, output: 'FAIL: api runs another commit\n' } : undefined) });
    expect(h.code).toBe(0);
    expect(h.out).toContain('rollback point: not one commit, or not read');
  });

  it('the list parsers', () => {
    expect(judgeD1List('db')({ code: 0, output: 'something else' })).toEqual({ ok: false, why: 'wrangler d1 migrations list db --remote printed something unexpected' });
    expect(judgeLedgerList(ENV)({ code: 0, output: 'hmm' })).toEqual({ ok: false, why: `usage-migrate ${ENV} printed something unexpected` });
    expect(judgeLedgerList(ENV)({ code: 1, output: 'Error: .secrets/sandbox-dev/neon.json has no DATABASE_URL_DIRECT' }).ok).toBe(false);
  });
});

describe('deploy:env: refusals before anything runs', () => {
  const refused = async (h: Promise<Harness>, why: RegExp) => {
    const r = await h;
    expect(r.code).toBe(1);
    expect(r.ran).toEqual([]);
    expect(r.asked).toEqual([]);
    expect(r.out).toMatch(why);
    expect(r.out).toContain('Nothing was run.');
  };

  it('a mainnet manifest (or any network but testnet)', async () => {
    const mainnet = MANIFEST.replace('"network": "testnet"', '"network": "mainnet"');
    expect(mainnet).not.toBe(MANIFEST);
    await refused(harness([ENV, '--yes'], { manifest: mainnet }), /REFUSED: envs\/sandbox-dev\.json is on "mainnet", not testnet: deploy:env deploys testnet envs only, never mainnet/u);
    await refused(harness([ENV, '--yes'], { manifest: MANIFEST.replace('"network": "testnet",', '') }), /is on undefined, not testnet/u);
  });

  it('a manifest the schema refuses, a missing one, a broken one', async () => {
    await refused(harness([ENV, '--yes'], { manifest: MANIFEST.replace(KEY, `pk_live_${'1'.repeat(32)}`) }), /does not pass the manifest schema/u);
    await refused(harness([ENV, '--yes'], { manifest: null }), /envs\/sandbox-dev\.json does not exist/u);
    await refused(harness([ENV, '--yes'], { manifest: '{' }), /is not JSON/u);
  });

  it('D1076: the EVM preview with a chain whose Permit2 pin is missing (the pages’ build would refuse it after the API is deployed)', async () => {
    // sandbox-dev's manifest has the preview on for both chains, and core pins both: no refusal (the other cases pass).
    expect(JSON.parse(MANIFEST).evm.preview.chains).toHaveProperty('84532');
    const pin = (id: number) => `REFUSED: envs/sandbox-dev.json evm.preview.chains.${id}: no Permit2 code hash is pinned for chain ${id} (PERMIT2_CODE_HASHES, docs/operations.md "Permit2 code hash pins"): pin it in a reviewed change before the preview is switched on for that chain`;
    const none = await harness([ENV, '--yes'], { pins: {} });
    await refused(Promise.resolve(none), /no Permit2 code hash is pinned for chain 84532/u);
    expect(none.out).toContain(pin(84532));
    expect(none.out).toContain(pin(11155111));
    const one = await harness([ENV, '--yes', '--dry-run'], { pins: { 84532: `0x${'a'.repeat(64)}` } });
    expect(one.code).toBe(1);
    expect(one.out).toContain(pin(11155111));
    expect(one.out).not.toContain(pin(84532));
    expect(one.out).toContain('Dry run: a real run would refuse.');
    // Without the block, no pin is needed.
    const off = JSON.stringify({ ...JSON.parse(MANIFEST), evm: undefined }, null, 2);
    expect((await harness([ENV, '--yes'], { manifest: off, pins: {} })).code).toBe(0);
  });

  it('sandbox-dev’s own `evm.mainnet.preview` (Base and Sonic): refused while a pin awaits the Tech Lead, each line naming the row; taken with the real pins once checked; refused with no pin', async () => {
    const parsed = JSON.parse(MANIFEST) as { evm?: { mainnet?: { preview?: { chains?: Record<string, unknown> } } } };
    expect(Object.keys(parsed.evm?.mainnet?.preview?.chains ?? {}).sort()).toEqual(['146', '8453']);
    const waiting = SWITCH_CHAINS.filter((id) => PERMIT2_PINS_AWAITING_TECH_LEAD.includes(id));
    if (waiting.length > 0) {
      const today = await harness([ENV, '--yes', '--dry-run'], { awaiting: PERMIT2_PINS_AWAITING_TECH_LEAD });
      expect(today.code).toBe(1);
      for (const id of waiting) expect(today.out).toContain(`REFUSED: envs/sandbox-dev.json evm.mainnet.preview.chains.${id}: awaiting the Tech Lead's check: the Permit2 pin for chain ${id} (PERMIT2_PINS_AWAITING_TECH_LEAD`);
      expect(today.ran).toEqual([]);
    }
    // After the checks: the real pins, both rows off the list.
    expect((await harness([ENV, '--yes'], { pins: PERMIT2_CODE_HASHES, awaiting: CLEARED })).code).toBe(0);
    expect(previewRefusals(parseManifest(ENV, MANIFEST), PERMIT2_CODE_HASHES, CLEARED)).toEqual([]);
    for (const id of SWITCH_CHAINS) {
      const { [id]: _gone, ...rest } = PERMIT2_CODE_HASHES;
      const unpinned = await harness([ENV, '--yes', '--dry-run'], { pins: rest, awaiting: CLEARED });
      expect(unpinned.code).toBe(1);
      expect(unpinned.out).toContain(`REFUSED: envs/sandbox-dev.json evm.mainnet.preview.chains.${id}: no Permit2 code hash is pinned for chain ${id}`);
    }
  });

  it('the staff mainnet demo’s EVM preview in a manifest that skipped the schema (not a sandbox* env): refused by the pre-flight whatever the pins say', () => {
    const real = parseManifest(ENV, MANIFEST);
    const block = { preview: { chains: { '8453': { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' } } } };
    // A hand-made copy under another name, never through the schema (which refuses it first).
    const staging = { ...real, name: 'staging', evm: { mainnet: block } } as unknown as Manifest;
    const PIN = `0x${'ab'.repeat(32)}`;
    expect(previewRefusals(staging, { 8453: PIN }, [])).toEqual([`envs/staging.json: evm.mainnet.preview is the staff mainnet demo's, for local*/sandbox* envs only: staging is not one`]);
    // The same block in sandbox-dev's own name, pinned and off the awaiting list: no refusal; with today's list: refused.
    const dev = { ...real, evm: { mainnet: block } } as unknown as Manifest;
    expect(previewRefusals(dev, { 8453: PIN }, [])).toEqual([]);
    expect(previewRefusals(dev, { 8453: PIN })).toEqual([`envs/sandbox-dev.json evm.mainnet.preview.chains.8453: awaiting the Tech Lead's check: the Permit2 pin for chain 8453 (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can't be switched on for that chain until then`]);
  });

  it('a Sonic (146) block, Sonic’s one switch in the staff demo: refused by the pre-flight while its pin awaits, taken once cleared', () => {
    const real = parseManifest(ENV, MANIFEST);
    const PIN = `0x${'ab'.repeat(32)}`;
    const dev = { ...real, evm: { mainnet: { preview: { chains: { '146': { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' } } } } } } as unknown as Manifest;
    expect(previewRefusals(dev, { 146: PIN })).toEqual([`envs/sandbox-dev.json evm.mainnet.preview.chains.146: awaiting the Tech Lead's check: the Permit2 pin for chain 146 (PERMIT2_PINS_AWAITING_TECH_LEAD, docs/operations.md "Permit2 code hash pins"): the preview can't be switched on for that chain until then`]);
    expect(previewRefusals(dev, { 146: PIN }, [])).toEqual([]);
    expect(previewRefusals(dev, {}, [])).toEqual([expect.stringMatching(/^envs\/sandbox-dev\.json evm\.mainnet\.preview\.chains\.146: no Permit2 code hash is pinned for chain 146 /u)]);
  });

  it('a dirty tree', async () => {
    await refused(harness([ENV, '--yes'], { git: { status: () => '?? notes.txt\n' } }), /REFUSED: the tree has uncommitted or untracked changes/u);
  });

  it('a HEAD that is neither origin/develop nor tagged <env>-YYYY-MM-DD', async () => {
    await refused(harness([ENV, '--yes'], { git: { develop: OTHER } }), /REFUSED: HEAD 6576104a9541 is neither origin\/develop \(0db0232781b3 as of your last git fetch\) nor tagged sandbox-dev-YYYY-MM-DD/u);
    await refused(harness([ENV, '--yes'], { git: { develop: null } }), /no such ref: git fetch origin/u);
    await refused(harness([ENV, '--yes'], { git: { develop: OTHER, tags: ['sandbox-dev-latest', 'other-2026-12-03', 'sandbox-dev-2026-13-01'] } }), /is neither origin\/develop/u);
  });

  it('a HEAD tagged <env>-YYYY-MM-DD qualifies without being origin/develop', async () => {
    const h = await harness([ENV, '--yes'], { git: { develop: OTHER, tags: ['sandbox-dev-2026-12-03'] } });
    expect(h.code).toBe(0);
    expect(h.out).toContain(`commit:   ${HEAD} (tag sandbox-dev-2026-12-03)`);
    const d = await harness([ENV, '--yes'], { git: { tags: ['sandbox-dev-2026-12-03'] } });
    expect(d.out).toContain(`commit:   ${HEAD} (origin/develop (as of your last git fetch), tag sandbox-dev-2026-12-03)`);
  });

  it('no recorded verify --full pass, an old one, another tree\'s', async () => {
    await refused(harness([ENV, '--yes'], { stamp: null }), /REFUSED: no record that `pnpm verify --full` passed on this tree \(266ac008bdae\)/u);
    await refused(harness([ENV, '--yes'], { stamp: stampOf({ finishedAt: new Date(T0 - 8 * 86_400_000).toISOString() }) }), /is older than 7 days/u);
    await refused(harness([ENV, '--yes'], { stamp: stampOf({ tree: OTHER }) }), /is for tree 0db0232781b3, not this one/u);
  });

  it('an assembled pass is as old as its oldest part (D985)', async () => {
    await refused(harness([ENV, '--yes'], { stamp: stampOf({ runs: 2, oldestPassAt: new Date(T0 - 8 * 86_400_000).toISOString() }) }), /is older than 7 days/u);
  });

  it('CLOUDFLARE_ENV or WRANGLER_CI_OVERRIDE_NAME set', async () => {
    await refused(harness([ENV, '--yes'], { env: { CLOUDFLARE_ENV: 'production' } }), /REFUSED: CLOUDFLARE_ENV is set/u);
    await refused(harness([ENV, '--yes'], { env: { WRANGLER_CI_OVERRIDE_NAME: 'x' } }), /REFUSED: WRANGLER_CI_OVERRIDE_NAME is set/u);
  });

  it('the stamps key: missing from the manifest, or another one in the shell', async () => {
    const noKey = MANIFEST.replace(`    "demoStampsPublishableKey": "${KEY}",\n`, '');
    expect(noKey).not.toBe(MANIFEST);
    await refused(harness([ENV, '--yes'], { manifest: noKey }), /has near\.demoStamps but no near\.demoStampsPublishableKey/u);
    // Without the stamps step, the key isn't needed.
    expect((await harness([ENV, '--yes', '--only', 'api'], { manifest: noKey })).code).toBe(0);
    expect((await harness([ENV, '--yes', '--from', 'watchdog'], { manifest: noKey })).code).toBe(0);
    expect((await harness([ENV, '--yes', '--from', 'check'], { manifest: noKey })).code).toBe(0);
    await refused(harness([ENV, '--yes'], { env: { HANA_STAMPS_PUBLISHABLE_KEY: 'pk_test_LDdtACFeHCNnfAE7rjZJchv7C88kHEPu7' } }), /HANA_STAMPS_PUBLISHABLE_KEY is set to another key/u);
    expect((await harness([ENV, '--yes'], { env: { HANA_STAMPS_PUBLISHABLE_KEY: KEY } })).code).toBe(0);
  });

  it('every refusal at once, each on its own line', async () => {
    const h = await harness([ENV, '--yes'], { git: { status: () => ' M x\n', develop: OTHER }, stamp: null, env: { CLOUDFLARE_ENV: 'x' } });
    expect(h.out.match(/^REFUSED: /gmu)).toHaveLength(4);
  });

  it('bad arguments', async () => {
    await expect(harness([])).rejects.toBeInstanceOf(CliError);
    await expect(harness(['local-dev'])).rejects.toThrow(/local\* envs run on wrangler dev/u);
    await expect(harness(['../etc'])).rejects.toThrow(/Invalid env name/u);
    await expect(harness([ENV, '--from', 'api', '--only', 'api'])).rejects.toThrow(/not both/u);
    await expect(harness([ENV, '--from', 'gen-api'])).rejects.toThrow(/Unknown step "gen-api"/u);
    await expect(harness([ENV, '--only', 'api,nope'])).rejects.toThrow(/Unknown step "nope"/u);
    await expect(harness([ENV, '--skip-verify-check', ' '])).rejects.toThrow(/needs a reason/u);
    await expect(harness([ENV, '--bogus'])).rejects.toBeInstanceOf(CliError);
  });
});

describe('deploy:env: the live API must answer the login relay\'s fixed route before the pages (D984, PR 243\'s review)', () => {
  const PAGES = `${ON}corepack pnpm --filter @hana-id/api run deploy:pages`;
  const URL_ = `${API}/v1/login-relay`;
  const oldApi = () => new Response('{"error":"Not found"}', { status: 404, headers: { 'content-type': 'application/json' } });

  it('asks the browser\'s question from the vault\'s origin, after the API deploy and just before the pages', async () => {
    const h = await harness([ENV, '--yes']);
    expect(h.code).toBe(0);
    expect(h.fetched).toEqual([
      { url: URL_, method: 'OPTIONS', headers: { origin: VAULT, 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-hana-relay-id, x-hana-relay-key' }, redirect: 'manual' },
    ]);
    const at = h.order.indexOf(`fetch ${URL_}`);
    expect(h.order[at - 1]).toBe(`${ON}corepack pnpm --filter @hana-id/api run deploy`);
    expect(h.order[at + 1]).toBe(PAGES);
    expect(h.out).toMatch(/^relay-route\s+pass \(the API answers \/v1\/login-relay \(x-hana-relay-id allowed\)\)/mu);
  });

  it('runs with --only pages and --from pages, and not when the pages are left out', async () => {
    for (const sel of [['--only', 'pages'], ['--from', 'pages']]) {
      const h = await harness([ENV, '--yes', ...sel]);
      expect(h.code).toBe(0);
      expect(h.fetched.map((f) => f.url)).toEqual([URL_]);
      expect(h.order.indexOf(`fetch ${URL_}`)).toBe(h.order.indexOf(PAGES) - 1);
    }
    for (const sel of [['--only', 'api,console'], ['--from', 'email-issuer']]) {
      const h = await harness([ENV, '--yes', ...sel]);
      expect(h.code).toBe(0);
      expect(h.fetched).toEqual([]);
      expect(h.out).toMatch(/^relay-route\s+skip: the pages are not deployed in this run$/mu);
    }
  });

  it('an API from before D984 (404, no CORS): --only pages deploys nothing and says why', async () => {
    const h = await harness([ENV, '--yes', '--only', 'pages'], { relayRoute: oldApi });
    expect(h.code).toBe(1);
    expect(deploysOf(h.ran)).toEqual([]);
    // A 404 is asked three times over about 30 s (a just-deployed version may not answer yet).
    expect(h.fetched).toHaveLength(3);
    expect(h.slept).toEqual([10_000, 20_000]);
    expect(h.out).toContain(`FAILED at relay-route: OPTIONS ${URL_} from ${VAULT} answered 404, not 204 (after 3 tries): the pages of this checkout use that route (D984) and would break every sign-in against this API`);
    expect(h.out).toContain('deploy the API from this checkout first (`--only api,pages`)');
    expect(h.out).toContain('Nothing was deployed by this run.');
    expect(h.out).toMatch(/^pages\s+not run$/mu);
  });

  it('a full run that fails the read stops after the API, before the pages, says to wait, and resumes from the pages', async () => {
    const h = await harness([ENV, '--yes'], { relayRoute: oldApi });
    expect(h.code).toBe(1);
    expect(deploysOf(h.ran)).toEqual(MANUAL.slice(8, 10));
    expect(h.out).toContain("answered 404, not 204 (after 3 tries): the API just deployed doesn't answer that route yet (3 tries over 30 s); the pages of this checkout need it (D984): wait a minute, then resume with `--from pages`");
    expect(h.out).not.toContain('deploy the API from this checkout first');
    expect(h.out).toContain('Deployed by this run, on 6576104a9541: files, api.');
    expect(h.out).toContain('  corepack pnpm deploy:env sandbox-dev --from pages');
    expect(h.out).toContain('Or roll back these, newest first: api, files');
    const only = await harness([ENV, '--yes', '--only', 'api,pages,console'], { relayRoute: oldApi });
    expect(only.out).toContain("the API just deployed doesn't answer that route yet");
    expect(only.out).toContain('  corepack pnpm deploy:env sandbox-dev --only pages,console');
  });

  it('a just-deployed API that answers on the second or third try: the pages go on', async () => {
    for (const late of [1, 2]) {
      let n = 0;
      const h = await harness([ENV, '--yes'], { relayRoute: () => (n++ < late ? oldApi() : relayRouteOk()) });
      expect(h.code).toBe(0);
      expect(h.fetched).toHaveLength(late + 1);
      expect(h.slept).toEqual([10_000, 20_000].slice(0, late));
      expect(h.out).toMatch(new RegExp(`^relay-route\\s+pass \\(the API answers /v1/login-relay \\(x-hana-relay-id allowed\\) \\(after ${late + 1} tries\\)\\)`, 'mu'));
      expect(deploysOf(h.ran)).toContain(`${ON}corepack pnpm --filter @hana-id/api run deploy:pages`);
    }
  });

  it('dry run: shows the read in the plan and makes no request', async () => {
    const h = await harness([ENV, '--dry-run', '--only', 'pages']);
    expect(h.code).toBe(0);
    expect(h.fetched).toEqual([]);
    expect(h.slept).toEqual([]);
    expect(h.out).toMatch(new RegExp(`preflight relay-route\\s+OPTIONS ${URL_.replace(/[.]/gu, '\\.')} \\(Origin: ${VAULT.replace(/[.]/gu, '\\.')}\\): must answer 204 allowing x-hana-relay-id`, 'u'));
  });

  describe('checkRelayRoute', () => {
    afterEach(() => vi.useRealTimers());
    /** A fetch answering from `answers` in turn (the last repeats); counts its calls. */
    const answering = (...answers: (() => Response | Error)[]) => {
      let calls = 0;
      const f = (async () => {
        const a = answers[Math.min(calls++, answers.length - 1)]!();
        if (a instanceof Error) throw a;
        return a;
      }) as unknown as typeof fetch;
      return { f, calls: () => calls };
    };
    const noWait = { sleep: async () => undefined };
    const ok204 = () => relayRouteOk();
    const netErr = () => new TypeError('fetch failed');

    it('204 with the header passes at once; case and spaces in the list don\'t matter', async () => {
      const a = answering(ok204);
      expect(await checkRelayRoute(a.f, `${API}/`, VAULT, noWait)).toEqual({ ok: true, note: 'the API answers /v1/login-relay (x-hana-relay-id allowed)' });
      expect(a.calls()).toBe(1);
      expect((await checkRelayRoute(answering(() => new Response(null, { status: 204, headers: { 'access-control-allow-headers': 'Content-Type,X-Hana-Relay-Id' } })).f, API, VAULT, noWait)).ok).toBe(true);
    });

    it('anything but a network error or a 404 is final at once, naming what came back', async () => {
      const fails: [() => Response, RegExp][] = [
        // An API whose preflight refuses the origin, or a generic preflight without the header.
        [() => new Response(null, { status: 403 }), /answered 403, not 204: /u],
        [() => new Response(null, { status: 204, headers: { 'access-control-allow-headers': 'content-type, x-hana-relay-key' } }), /answered 204 without x-hana-relay-id in access-control-allow-headers/u],
        [() => new Response(null, { status: 204 }), /answered 204 without x-hana-relay-id/u],
        // A redirect (e.g. to a login page) is not followed and fails.
        [() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }), /answered 302, not 204: /u],
        [() => new Response('busy', { status: 503 }), /answered 503, not 204: /u],
      ];
      for (const [r, re] of fails) {
        const a = answering(r, ok204);
        const v = await checkRelayRoute(a.f, API, VAULT, noWait);
        expect(v.ok).toBe(false);
        expect(v.ok ? '' : v.why).toMatch(re);
        expect(a.calls()).toBe(1);
      }
    });

    it('a network error or a 404 is asked again: three tries, 10 s then 20 s apart (fake timers, nothing waited)', async () => {
      vi.useFakeTimers();
      const a = answering(netErr, oldApi, ok204);
      const pending = checkRelayRoute(a.f, API, VAULT);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(a.calls()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(a.calls()).toBe(2);
      await vi.advanceTimersByTimeAsync(19_999);
      expect(a.calls()).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toEqual({ ok: true, note: 'the API answers /v1/login-relay (x-hana-relay-id allowed) (after 3 tries)' });
      expect(a.calls()).toBe(3);
    });

    it('still failing after three tries: the last answer, and with the API just deployed, wait and resume', async () => {
      const net = answering(netErr);
      const v = await checkRelayRoute(net.f, API, VAULT, noWait);
      expect(net.calls()).toBe(3);
      expect(v.ok ? '' : v.why).toMatch(/failed \(after 3 tries\) \(fetch failed\): the API's fixed login-relay route could not be checked, so the pages are not deployed$/u);
      const now = await checkRelayRoute(answering(oldApi).f, API, VAULT, { ...noWait, apiDeployedNow: true });
      expect(now.ok ? '' : now.why).toMatch(/answered 404, not 204 \(after 3 tries\): the API just deployed doesn't answer that route yet .*resume with `--from pages`/u);
      const netNow = await checkRelayRoute(answering(netErr).f, API, VAULT, { ...noWait, apiDeployedNow: true });
      expect(netNow.ok ? '' : netNow.why).toMatch(/could not be checked, so the pages are not deployed; the API just deployed doesn't answer/u);
      // A 204 without the header is not a delay: it never says to wait.
      const wrong = await checkRelayRoute(answering(() => new Response(null, { status: 204 }), ok204).f, API, VAULT, { ...noWait, apiDeployedNow: true });
      expect(wrong.ok ? '' : wrong.why).toMatch(/answered 204 without x-hana-relay-id in access-control-allow-headers: .*check the API just deployed is this checkout's \(`deploy-check <env>`\), then resume with `--from pages`$/u);
      expect(wrong.ok ? '' : wrong.why).not.toMatch(/wait a minute/u);
      const refused = await checkRelayRoute(answering(() => new Response(null, { status: 403 })).f, API, VAULT, { ...noWait, apiDeployedNow: true });
      expect(refused.ok ? '' : refused.why).toMatch(/answered 403, not 204: .*check the API just deployed/u);
    });
  });
});

describe('deploy:env: --from, --only, --dry-run, the question, --skip-verify-check', () => {
  it('--from: install, the gens and the pre-flight still run; the deploys before it don\'t', async () => {
    const h = await harness([ENV, '--yes', '--from', 'admin']);
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([...MANUAL.slice(0, 8), ...PREFLIGHT, ...MANUAL.slice(14)]);
    expect(h.out).toMatch(/^files\s+skip: before --from admin$/mu);
  });

  it('--from a check runs only the checks after the pre-flight', async () => {
    const h = await harness([ENV, '--yes', '--from', 'check']);
    expect(deploysOf(h.ran)).toEqual([]);
    expect(h.ran.slice(-3)).toEqual(MANUAL.slice(-3));
  });

  it('--only: just those deploys (in the runbook\'s order, whatever order given), and the checks listed', async () => {
    const h = await harness([ENV, '--yes', '--only', 'admin', '--only', 'files,check']);
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([...MANUAL.slice(0, 8), ...PREFLIGHT.filter((c) => !c.includes('apps/watchdog')), MANUAL[8], MANUAL[14], MANUAL[18]]);
  });

  it('leaves the watchdog\'s D1 out of the pre-flight when neither its deploy nor its check runs (its own login, D86)', async () => {
    const h = await harness([ENV, '--yes', '--only', 'files,api,pages,email-issuer,console,console-auth,admin,demo,stamps,check,check-near-reviewed']);
    expect(h.code).toBe(0);
    expect(h.ran).not.toContain(PREFLIGHT[4]);
    expect(h.out).toMatch(/^migrations-watchdog\s+skip: the watchdog is neither deployed nor checked in this run$/mu);
    expect((await harness([ENV, '--yes', '--only', 'check-watchdog'])).ran).toContain(PREFLIGHT[4]);
  });

  it('--dry-run runs nothing, asks nothing, and prints every command', async () => {
    const h = await harness([ENV, '--dry-run']);
    expect(h.code).toBe(0);
    expect(h.ran).toEqual([]);
    expect(h.asked).toEqual([]);
    for (const c of [...MANUAL, ...PREFLIGHT]) expect(h.out).toContain(c);
    expect(h.out).toContain('Dry run: nothing was run.');
    expect(readdirSync(h.logDir)).toEqual([]);
  });

  it('--dry-run with a refusal says a real run would refuse, and exits 1', async () => {
    const h = await harness([ENV, '--dry-run'], { stamp: null });
    expect(h.code).toBe(1);
    expect(h.ran).toEqual([]);
    expect(h.out).toContain('Dry run: a real run would refuse. Nothing was run.');
  });

  it('asks for the env name unless --yes; any other answer stops it with nothing run', async () => {
    const no = await harness([ENV], { answer: 'yes' });
    expect(no.code).toBe(1);
    expect(no.ran).toEqual([]);
    expect(no.asked).toEqual(['\nThis deploys 6576104a9541 to sandbox-dev. Type the env name (sandbox-dev) to go on: ']);
    expect(no.out).toContain('Stopped: nothing was run.');
    // No answer at all (end of input: no terminal) says how to run it (D989).
    const none = await harness([ENV], { answer: '' });
    expect(none.code).toBe(1);
    expect(none.ran).toEqual([]);
    expect(none.out).toContain('Stopped: nothing was run. No answer was read: run it in your own terminal, or pass --yes.');
    // No terminal and no --yes: refused after the plan, before anything runs, without asking (D989).
    const noTty = await harness([ENV], { interactive: false });
    expect(noTty.code).toBe(1);
    expect(noTty.ran).toEqual([]);
    expect(noTty.asked).toEqual([]);
    expect(noTty.out).toContain('Steps (in order;');
    expect(noTty.out).toContain('REFUSED: there is no terminal to ask on, and this asks you to type sandbox-dev before it deploys: run it in your own terminal, or pass --yes.\nNothing was run.');
    expect((await harness([ENV, '--yes'], { interactive: false })).code).toBe(0);
    expect((await harness([ENV, '--dry-run'], { interactive: false })).code).toBe(0);
    const yes = await harness([ENV], { answer: ' sandbox-dev ' });
    expect(yes.code).toBe(0);
    expect(yes.ran.length).toBeGreaterThan(20);
    expect((await harness([ENV, '--yes'])).asked).toEqual([]);
  });

  it('--skip-verify-check deploys without the record, loudly, and says so in the summary', async () => {
    const h = await harness([ENV, '--yes', '--skip-verify-check', 'verify --full passed on the PR head'], { stamp: null });
    expect(h.code).toBe(0);
    expect(h.out).toContain('!!! WARNING: --skip-verify-check: deploying without a recorded `pnpm verify --full` pass on this tree. Reason given: verify --full passed on the PR head');
    expect(readFileSync(join(h.logDir, 'summary.txt'), 'utf8')).toContain('!!! Deployed WITHOUT a recorded `pnpm verify --full` pass (--skip-verify-check): verify --full passed on the PR head');
  });

  it('says what changed since the env\'s last deploy tag: a hana-signer change is a warning, migrations a note', async () => {
    const h = await harness([ENV, '--dry-run'], { git: { diff: 'contracts/hana-signer/src/lib.rs\napps/api/migrations/0036_x.sql\n' } });
    expect(h.out).toContain('WARNING: contracts/hana-signer changed since sandbox-dev-2026-12-02 (1 file(s)): a contract upgrade is manual');
    expect(h.out).toContain('note:     migration files changed since sandbox-dev-2026-12-02: apps/api/migrations/0036_x.sql');
    const tagged = await harness([ENV, '--dry-run'], { git: { tags: ['sandbox-dev-2026-12-02'] } });
    expect(tagged.out).toContain('since sandbox-dev-2026-12-01'); // the tag on HEAD itself isn't the last deploy
  });

  const SHELL = 'shell:    set here or in a .env file wrangler loads (file:NAME), passed to every command, values not shown; check they are meant for sandbox-dev: ';

  it('names the shell variables that change where a deploy goes, never their values', async () => {
    const h = await harness([ENV, '--dry-run'], { env: { CLOUDFLARE_API_TOKEN: 'cf-token-value-123', HANA_STAMPS_ORIGIN: 'https://elsewhere.example', PATH: '/bin' } });
    expect(h.out).toContain(`${SHELL}HANA_STAMPS_ORIGIN, CLOUDFLARE_API_TOKEN\n`);
    expect(h.out).not.toContain('cf-token-value-123');
    expect(h.out).not.toContain('elsewhere.example');
    expect((await harness([ENV, '--dry-run'])).out).not.toContain('shell:');
  });

  // PR 527's review, LOW-3, and PR 528's security review (L2-L4): what changes the account, the API endpoint, the
  // login, the credentials, the connection or the built code. Listed here by hand, so dropping one from
  // NOTED_VARIABLES fails its case.
  const ADDED = [
    'CF_ACCOUNT_ID',
    'CF_API_TOKEN',
    'CLOUDFLARE_API_KEY',
    'CF_API_KEY',
    'CLOUDFLARE_EMAIL',
    'CF_EMAIL',
    'CLOUDFLARE_AUTH_PROFILE',
    'CLOUDFLARE_AUTH_USE_KEYRING',
    'CLOUDFLARE_API_HEADERS',
    'WRANGLER_CLIENT_ID',
    'WRANGLER_CF_AUTHORIZATION_TOKEN',
    'CLOUDFLARE_ACCESS_CLIENT_ID',
    'CLOUDFLARE_ACCESS_CLIENT_SECRET',
    'WRANGLER_BUILD_CONDITIONS',
    'WRANGLER_BUILD_PLATFORM',
    'NODE_ENV',
    'HTTPS_PROXY',
    'https_proxy',
    'HTTP_PROXY',
    'http_proxy',
    'NODE_EXTRA_CA_CERTS',
    'NODE_TLS_REJECT_UNAUTHORIZED',
  ];
  it.each(ADDED)('names %s when it is set, never its value', async (name) => {
    const value = name === 'CLOUDFLARE_API_HEADERS' ? '{"authorization":"Bearer hdr-secret-77"}' : `value-of-${name.toLowerCase()}-77`;
    const h = await harness([ENV, '--dry-run'], { env: { [name]: value, PATH: '/bin' } });
    expect(h.out).toContain(`${SHELL}${name}\n`);
    expect(h.out).not.toContain(value);
    expect(h.out).not.toContain('-77');
  });

  it.each(ADDED)('names %s when a .env file wrangler loads sets it', async (name) => {
    const h = await harness([ENV, '--dry-run'], { dotEnv: () => [`apps/api/.env:${name}`] });
    expect(h.out).toContain(`${SHELL}apps/api/.env:${name}\n`);
  });

  it('names CLOUDFLARE_AUTH_PROFILE and CLOUDFLARE_API_HEADERS together, with the token and a .env file, and no value of any', async () => {
    const h = await harness([ENV, '--dry-run'], { env: { CLOUDFLARE_API_TOKEN: 'cf-token-value-123', CLOUDFLARE_AUTH_PROFILE: 'other-login', CLOUDFLARE_API_HEADERS: '{"x-auth":"hdr-secret-99"}', PATH: '/bin' }, dotEnv: () => ['apps/demo/.env.local:HTTPS_PROXY'] });
    expect(h.out).toContain(`${SHELL}CLOUDFLARE_API_TOKEN, CLOUDFLARE_AUTH_PROFILE, CLOUDFLARE_API_HEADERS, apps/demo/.env.local:HTTPS_PROXY\n`);
    for (const v of ['cf-token-value-123', 'other-login', 'hdr-secret-99']) expect(h.out).not.toContain(v);
  });

  // PR 528's review, N1: the run record's redact must leave the line whole whatever the last name is.
  it.each([...NOTED_VARIABLES])('the shell line naming %s alone, or from a .env file, passes the run record\'s redact unchanged', (name) => {
    for (const names of [[name], [`apps/api/.env:${name}`], [...NOTED_VARIABLES, name]]) {
      const line = shellLine(names, ENV)!;
      expect(redact(line)).toBe(line);
    }
  });

  it('notedNames: the shell first, in NOTED_VARIABLES order, then the files', () => {
    expect(notedNames({ NODE_ENV: 'x', CLOUDFLARE_API_TOKEN: 'y', OTHER: 'z' }, () => ['apps/api/.env:CF_EMAIL'])).toEqual(['CLOUDFLARE_API_TOKEN', 'NODE_ENV', 'apps/api/.env:CF_EMAIL']);
    expect(shellLine([], ENV)).toBeNull();
  });

  // D1159 (the Tech Lead's option A, 2026-12-17): wrangler's settings that send the API calls or the login elsewhere
  // are refused, from the shell or a .env file, named and never shown. Listed by hand, so dropping one fails its case.
  const ENDPOINTS = ['CLOUDFLARE_API_BASE_URL', 'CF_API_BASE_URL', 'WRANGLER_TOKEN_URL', 'WRANGLER_AUTH_DOMAIN', 'WRANGLER_AUTH_URL', 'WRANGLER_API_ENVIRONMENT', 'CLOUDFLARE_COMPLIANCE_REGION'];
  const endpointRefusal = (name: string, where: string) => `REFUSED: ${name} is set (${where}): it sends wrangler's API calls or login elsewhere; unset it and run again.`;

  it.each(ENDPOINTS)('refuses %s set in the shell, naming it, never its value; nothing runs', async (name) => {
    const h = await harness([ENV, '--yes'], { env: { [name]: 'https://u:endpoint-secret-77@elsewhere.example', PATH: '/bin' } });
    expect(h.code).toBe(1);
    expect(h.ran).toEqual([]);
    expect(h.out).toContain(endpointRefusal(name, 'in the shell'));
    expect(h.out).not.toContain('endpoint-secret-77');
    expect(h.out).not.toContain('elsewhere.example');
    // Refused, not noted: the shell line doesn't name it.
    expect(h.out).not.toMatch(new RegExp(`shell: .*${name}`, 'u'));
  });

  it.each(ENDPOINTS)('refuses %s set in a .env file wrangler loads, naming the file; nothing runs', async (name) => {
    const h = await harness([ENV, '--dry-run'], { dotEnv: () => [`apps/api/.env.local:${name}`, 'apps/api/.env:HTTPS_PROXY'] });
    expect(h.code).toBe(1);
    expect(h.ran).toEqual([]);
    expect(h.out).toContain(endpointRefusal(name, 'in apps/api/.env.local'));
  });

  it('the real scan finds each of them in a .env file, never printing the value', async () => {
    for (const name of ENDPOINTS) {
      fakeDotEnv({ 'apps/api/.env': `${name}=https://u:file-secret-88@elsewhere.example\n` });
      try {
        const h = await harness([ENV, '--yes'], { env: { PATH: '/bin' }, dotEnv: 'files' });
        expect(h.code, name).toBe(1);
        expect(h.ran, name).toEqual([]);
        expect(h.out).toContain(endpointRefusal(name, 'in apps/api/.env'));
        expect(h.out).not.toContain('file-secret-88');
      } finally {
        fakeDotEnv();
      }
    }
  });

  it("a .env file that can't be read is refused (it could set one); the noted-only names still only note", async () => {
    const h = await harness([ENV, '--dry-run'], { dotEnv: () => ['apps/api/.env:(unreadable)'] });
    expect(h.code).toBe(1);
    expect(h.out).toContain("REFUSED: apps/api/.env can't be read, so it can't be checked for wrangler's endpoint settings: make it a readable file, or remove it, and run again.");
    // Only the files wrangler loads (.env, .env.local) refuse: a tracked .env.example naming one never does.
    for (const entry of ['apps/api/.env.example:WRANGLER_AUTH_URL', 'apps/api/.env.production:CLOUDFLARE_API_BASE_URL', 'apps/api/.env.example:(unreadable)']) {
      const other = await harness([ENV, '--dry-run'], { dotEnv: () => [entry] });
      expect(other.code, entry).toBe(0);
      expect(other.out).not.toContain('REFUSED');
    }
    const ok = await harness([ENV, '--dry-run'], { env: { CLOUDFLARE_API_HEADERS: '{"a":"b"}', WRANGLER_CLIENT_ID: 'x', CLOUDFLARE_ACCESS_CLIENT_SECRET: 'y', PATH: '/bin' } });
    expect(ok.code).toBe(0);
  });

  it('the lists: refused names are scanned for and never noted; the headers, token, key and Access variables stay noted', () => {
    for (const name of ENDPOINTS) {
      expect(NOTED_VARIABLES as readonly string[]).not.toContain(name);
      expect(DOTENV_SCANNED).toContain(name);
    }
    for (const name of ['CLOUDFLARE_API_HEADERS', 'CLOUDFLARE_API_TOKEN', 'CF_API_TOKEN', 'CLOUDFLARE_API_KEY', 'CF_API_KEY', 'WRANGLER_CLIENT_ID', 'WRANGLER_CF_AUTHORIZATION_TOKEN', 'CLOUDFLARE_ACCESS_CLIENT_ID', 'CLOUDFLARE_ACCESS_CLIENT_SECRET']) {
      expect(NOTED_VARIABLES as readonly string[]).toContain(name);
    }
    expect(notedNames({}, () => ['apps/api/.env:WRANGLER_AUTH_URL', 'apps/api/.env:HTTPS_PROXY'])).toEqual(['apps/api/.env:HTTPS_PROXY']);
  });

  // PR 528's review: an injected environment alone no longer turns the scan off; only `dotEnv: null` does.
  it('dotEnvScanOf: the given scan; none only for dotEnv: null; otherwise the files, an injected env or not', () => {
    const given = () => ['x'];
    const injected: DeployEnvDeps[] = [{ env: {} }, { env: { PATH: '/bin' } }, { env: {}, readManifestText: () => null }];
    const givenWithEnv: DeployEnvDeps = { env: {}, dotEnv: given };
    const noneWithEnv: DeployEnvDeps = { env: {}, dotEnv: null };
    expect(dotEnvScanOf({ dotEnv: given })).toBe(given);
    expect(dotEnvScanOf(givenWithEnv)).toBe(given);
    expect(dotEnvScanOf({})).toBe(defaultDotEnvScan);
    for (const deps of injected) expect(dotEnvScanOf(deps)).toBe(defaultDotEnvScan);
    expect(dotEnvScanOf({ dotEnv: null })).toBe(NO_DOTENV_SCAN);
    expect(dotEnvScanOf(noneWithEnv)).toBe(NO_DOTENV_SCAN);
    expect(NO_DOTENV_SCAN()).toEqual([]);
  });

  it('deploy:env with an injected env but no dotEnv still reads the .env files, names only', async () => {
    fakeDotEnv({ 'apps/api/.env': 'CF_EMAIL=someone-secret@example.com\nOTHER=1\n' });
    try {
      const h = await harness([ENV, '--dry-run'], { env: { PATH: '/bin' }, dotEnv: 'files' });
      expect(h.out).toContain(`${SHELL}apps/api/.env:CF_EMAIL\n`);
      expect(h.out).not.toContain('someone-secret');
      expect([...new Set(dotEnvFiles.read)]).toEqual(['apps/api/.env']);
    } finally {
      fakeDotEnv();
    }
  });

  it('deploy:env with dotEnv: null reads no .env file', async () => {
    fakeDotEnv({ 'apps/api/.env': 'CF_EMAIL=x@example.com\n' });
    try {
      const h = await harness([ENV, '--dry-run'], { env: { PATH: '/bin' } });
      expect(h.out).not.toContain('apps/api/.env');
      expect(dotEnvFiles.read).toEqual([]);
    } finally {
      fakeDotEnv();
    }
  });

  it('dotEnvAssigned: the noted names each .env file sets, never a value; an unreadable file is named', () => {
    const files: Record<string, string> = {
      '/a/.env': 'CLOUDFLARE_API_TOKEN=tok-secret-1\nexport HTTPS_PROXY = http://user:pw-secret-2@proxy\nOTHER=x\n# CF_EMAIL=commented\nCLOUDFLARE_API_TOKEN=again\n',
      '/a/.env.local': 'CLOUDFLARE_AUTH_PROFILE: other\n',
      '/a/README.md': 'CLOUDFLARE_EMAIL=nope\n',
    };
    const listDir = (d: string) => (d === '/a' ? ['.env', '.env.local', 'README.md', '.env.broken'] : d === '/b' ? [] : (() => { throw new Error('no dir'); })());
    const read = (f: string) => { if (f in files) return files[f]!; throw new Error('EACCES'); };
    const out = dotEnvAssigned(NOTED_VARIABLES, ['/a', '/b', '/missing'], listDir, read);
    expect(out).toEqual([
      { file: '/a/.env', name: 'CLOUDFLARE_API_TOKEN' },
      { file: '/a/.env', name: 'HTTPS_PROXY' },
      { file: '/a/.env.broken', name: null },
      { file: '/a/.env.local', name: 'CLOUDFLARE_AUTH_PROFILE' },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/secret|other|again/u);
  });

  it('shows the steps the recorded verify run skipped', async () => {
    const h = await harness([ENV, '--dry-run'], { stamp: stampOf({ skipped: ['EVM delegate (forge fmt, test + artifacts check): Foundry not installed'] }) });
    expect(h.out).toContain('verify:   that run skipped EVM delegate (forge fmt, test + artifacts check): Foundry not installed');
  });

  it('says when the recorded pass was assembled from several runs (--resume, D985) and names each test that passed only on a retry, and each earlier failure', async () => {
    const oldest = new Date(T0 - 5 * 3_600_000).toISOString();
    const h = await harness([ENV, '--dry-run'], {
      stamp: stampOf({ runs: 2, oldestPassAt: oldest, flaky: ['Playwright (webkit): approval-dividers.spec.ts:84 › x [webkit]'], earlierFailures: ['Playwright (chromium): demo-gas-free.spec.ts:118 › y [chromium]'] }),
    });
    expect(h.out).toContain(`(this tree) at ${new Date(T0 - 3_600_000).toISOString()}, assembled from 2 runs (--resume), the oldest part from ${oldest}`);
    expect(h.out).toContain('verify:   passed only on a retry: Playwright (webkit): approval-dividers.spec.ts:84 › x [webkit]');
    expect(h.out).toContain('verify:   failed in an earlier run, passed on resume: Playwright (chromium): demo-gas-free.spec.ts:118 › y [chromium]');
    const one = await harness([ENV, '--dry-run']);
    expect(one.out).not.toContain('assembled from');
    expect(one.out).not.toContain('passed only on a retry');
    expect(one.out).not.toContain('failed in an earlier run');
    // A pass of one run that came after a failure no resume could pass over (a never-retried test): said as such.
    const alone = await harness([ENV, '--dry-run'], { stamp: stampOf({ earlierFailures: ['unit tests: apps/api/test/r.test.ts > races'] }) });
    expect(alone.out).toContain('verify:   failed in an earlier run, then one run passed every step: unit tests: apps/api/test/r.test.ts > races');
  });

  it('deployTagRe: <env>-YYYY-MM-DD, or the day\'s next deploy <env>-YYYY-MM-DDb … z (D1051)', () => {
    const re = deployTagRe(ENV);
    expect(['sandbox-dev-2026-12-03', 'sandbox-dev-2027-01-31', 'sandbox-dev-2026-12-09b', 'sandbox-dev-2026-12-09z'].every((t) => re.test(t))).toBe(true);
    expect(['sandbox-dev-2026-12-3', 'sandbox-dev-2026-00-01', 'sandbox-dev-2026-12-32', 'xsandbox-dev-2026-12-03', 'sandbox-dev-2026-12-03-b', 'sandbox-dev-2026-12-03a', 'sandbox-dev-2026-12-03bb', 'sandbox-dev-2026-12-03B'].some((t) => re.test(t))).toBe(false);
    expect(() => deployTagRe('a.*')).toThrow(/Invalid env name/u);
  });

  it('every deploy step is selectable', () => {
    expect(DEPLOY_STEPS).toEqual(['files', 'api', 'pages', 'email-issuer', 'console', 'console-auth', 'admin', 'demo', 'stamps', 'watchdog']);
  });
});

describe('deploy:env: the real runner (on node -e only)', () => {
  const sink = () => {
    const parts: string[] = [];
    return { parts, stream: { write: (b: Buffer | string) => (parts.push(String(b)), true) } as unknown as NodeJS.WritableStream };
  };

  it('streams stdout and stderr, keeps them for the verdict, writes the log, returns the exit status', async () => {
    const dir = testTempDir('runner-');
    const out = sink();
    const err = sink();
    const log = join(dir, 'step.log');
    const r = await spawnRunner({ argv: [process.execPath, '-e', 'console.log("hello " + process.env.X); console.error("Deploy refused: test"); process.exit(3)'], env: { X: 'there' } }, log, {
      cwd: dir,
      env: { PATH: process.env.PATH, CLOUDFLARE_ENV: 'must-not-pass' },
      out: out.stream,
      err: err.stream,
    });
    expect(r.code).toBe(3);
    expect(r.output).toContain('hello there');
    expect(r.output).toContain('Deploy refused: test');
    expect(out.parts.join('')).toContain('hello there');
    expect(err.parts.join('')).toContain('Deploy refused: test');
    const text = readFileSync(log, 'utf8');
    expect(text).toMatch(/^\$ X=there .+ -e /u);
    expect(text).toContain('hello there');
  });

  it('runs commands without CLOUDFLARE_ENV and WRANGLER_CI_OVERRIDE_NAME', async () => {
    const dir = testTempDir('runner-');
    const out = sink();
    const r = await spawnRunner({ argv: [process.execPath, '-e', 'console.log(JSON.stringify([process.env.CLOUDFLARE_ENV ?? null, process.env.WRANGLER_CI_OVERRIDE_NAME ?? null]))'], env: {} }, join(dir, 'x.log'), {
      cwd: dir,
      env: { PATH: process.env.PATH, CLOUDFLARE_ENV: 'a', WRANGLER_CI_OVERRIDE_NAME: 'b' },
      out: out.stream,
      err: sink().stream,
    });
    expect(r.code).toBe(0);
    expect(r.output.trim()).toBe('[null,null]');
  });

  it('runs the argv without a shell: metacharacters reach the program as they are', async () => {
    const dir = testTempDir('runner-');
    const tricky = ['$(touch pwned)', '; touch pwned2', '`id`', "a'b\"c", '*'];
    const prog = 'console.log(JSON.stringify(process.argv.slice(1)))';
    const r = await spawnRunner({ argv: [process.execPath, '-e', prog, ...tricky], env: {} }, join(dir, 'x.log'), { cwd: dir, env: { PATH: process.env.PATH }, out: sink().stream, err: sink().stream });
    expect(JSON.parse(r.output)).toEqual(tricky);
    const t = await terminalRunner({ argv: [process.execPath, '-e', `require('fs').writeFileSync('args.json', JSON.stringify(process.argv.slice(1)))`, ...tricky], env: {} }, join(dir, 't.log'), { cwd: dir, env: { PATH: process.env.PATH }, useScript: false, stdio: 'ignore' });
    expect(t.code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'args.json'), 'utf8'))).toEqual(tricky);
    expect(readdirSync(dir).filter((f) => f.startsWith('pwned'))).toEqual([]);
  });

  it('the exit status for a signal is 128 + its number', () => {
    expect(signalStatus('SIGINT')).toBe(130);
    expect(signalStatus('SIGTERM')).toBe(143);
    expect(signalStatus('SIGKILL')).toBe(137);
    expect(signalStatus('SIGHUP')).toBe(129);
    expect(signalStatus(null)).toBe(1);
  });

  it('terminal runner without script(1): the terminal inherited, judged by the exit status, the log says so', async () => {
    const dir = testTempDir('runner-');
    const log = join(dir, 'd.log');
    const r = await terminalRunner({ argv: [process.execPath, '-e', 'process.exit(4)'], env: {} }, log, { cwd: dir, env: { PATH: process.env.PATH }, useScript: false, stdio: 'ignore' });
    expect(r).toEqual({ code: 4, output: '', unseen: true });
    expect(readFileSync(log, 'utf8')).toContain('its output went to the terminal only');
    expect(statSync(log).mode & 0o777).toBe(0o600);
    const missing = await terminalRunner({ argv: ['hana-no-such-program-deploy-env'], env: {} }, log, { cwd: dir, env: { PATH: '' }, useScript: false, stdio: 'ignore' });
    expect(missing.code).toBe(127);
  });

  it.runIf(process.platform === 'darwin' && existsSync(SCRIPT_BIN))('terminal runner with script(1): the command sees a terminal, its output is logged and read back', async () => {
    const dir = testTempDir('runner-');
    const log = join(dir, 'd.log');
    const prog = 'console.log("tty:" + Boolean(process.stdin.isTTY && process.stdout.isTTY) + ":" + process.env.X); console.error("Deploy refused: test"); process.exit(3)';
    const r = await terminalRunner({ argv: [process.execPath, '-e', prog], env: { X: 'y' } }, log, { cwd: dir, env: { PATH: process.env.PATH, CLOUDFLARE_ENV: 'must-not-pass' }, stdio: 'ignore' });
    expect(r.code).toBe(3);
    expect(r.output).toContain('tty:true:y');
    expect(r.output).toContain('Deploy refused: test');
    expect(judgeCommand(r, 'deploy')).toEqual({ ok: false, why: 'refused: Deploy refused: test' });
    expect(statSync(log).mode & 0o777).toBe(0o600);
  });

  it('plainText strips colour codes and carriage returns', () => {
    expect(plainText('\u001b[33mtrue\u001b[39m\r\nDeploy \u001b[1mrefused\u001b[22m\r\n')).toBe('true\nDeploy refused\n');
  });

  it('a program that doesn\'t exist is exit 127', async () => {
    const dir = testTempDir('runner-');
    const r = await spawnRunner({ argv: ['hana-no-such-program-deploy-env'], env: {} }, join(dir, 'x.log'), { cwd: dir, env: { PATH: '' }, out: sink().stream, err: sink().stream });
    expect(r.code).toBe(127);
    expect(r.output).toContain('could not start hana-no-such-program-deploy-env');
  });
});

describe('deploy:env: the deploy tag, made and pushed after a pass (D1051; printed only before, D989)', () => {
  it('the push carries the deploy tag only, even with push.followTags=true and another annotated tag here (a real git)', () => {
    const dir = testTempDir('tagpush-');
    const g = (cwd: string, ...a: string[]) => {
      const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const bare = join(dir, 'origin.git');
    const work = join(dir, 'work');
    const hooks = join(dir, 'no-hooks');
    mkdirSync(hooks);
    g(dir, 'init', '-q', '--bare', '-b', 'develop', bare);
    g(dir, 'init', '-q', '-b', 'develop', work);
    for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['core.hooksPath', hooks], ['tag.gpgSign', 'false'], ['push.followTags', 'true']]) g(work, 'config', k!, v!);
    g(work, 'commit', '-q', '--allow-empty', '-m', 'one');
    g(work, 'remote', 'add', 'origin', bare);
    g(work, 'push', '-q', '--no-follow-tags', 'origin', 'develop');
    g(work, 'tag', '-a', 'stray-annotated', '-m', 'not for origin');
    const head = g(work, 'rev-parse', 'HEAD');
    const out = deployTag({ git: gitIn(work), write: gitWriteIn(work), env: ENV, head, now: T0 });
    expect(out.join('\n')).toContain('Deploy tag: pushed to origin');
    expect(g(bare, 'tag', '-l')).toBe(`sandbox-dev-${localDay(T0)}`);
    expect(tagPushArgv('x')).toEqual(['push', '--no-follow-tags', 'origin', 'refs/tags/x:refs/tags/x']);
  });

  it("git writes never prompt: GIT_TERMINAL_PROMPT=0 and ssh in batch mode, unless GIT_SSH_COMMAND is the person's", () => {
    const quiet = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never' };
    expect(gitWriteEnv({ PATH: '/bin' })).toEqual({ PATH: '/bin', ...quiet, GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' });
    expect(gitWriteEnv({ GIT_SSH_COMMAND: 'ssh -i k', GIT_TERMINAL_PROMPT: '1', GIT_ASKPASS: '/bin/helper' })).toEqual({ GIT_SSH_COMMAND: 'ssh -i k', ...quiet });
    // core.sshCommand: kept, in batch mode.
    expect(gitWriteEnv({}, 'ssh -i ~/.ssh/deploy')).toEqual({ ...quiet, GIT_SSH_COMMAND: 'ssh -i ~/.ssh/deploy -o BatchMode=yes' });
    expect(gitWriteEnv({ GIT_SSH_COMMAND: 'mine' }, 'ssh -i x')).toMatchObject({ GIT_SSH_COMMAND: 'mine' });
  });

  it.skipIf(process.env.GIT_SSH_COMMAND !== undefined)('gitWriteIn reads core.sshCommand from the repository and keeps it, in batch mode (a real git)', () => {
    const dir = testTempDir('sshcmd-');
    const work = join(dir, 'work');
    spawnSync('git', ['init', '-q', work]);
    const bin = join(dir, 'fake-ssh.sh');
    // A stand-in ssh that notes its arguments and fails: git runs it for an ssh URL.
    writeFileSync(bin, `#!/bin/sh\necho "$@" > ${join(dir, 'args.txt')}\nexit 1\n`, { mode: 0o755 });
    spawnSync('git', ['config', 'core.sshCommand', bin], { cwd: work });
    const r = gitWriteIn(work)(['ls-remote', 'git@example.invalid:x/y.git']);
    expect(r.status).not.toBe(0);
    expect(readFileSync(join(dir, 'args.txt'), 'utf8')).toMatch(/^-o BatchMode=yes /u);
  });

  const today = localDay(T0);
  /** `git log` since the last tag, as GitHub's merges write it. */
  const LOG = [
    'Merge pull request #372 from Hana-Technology/next\x1fRelease next @ 54b91303 into develop (sandbox-dev deploy)\n\x1e',
    'Merge pull request #369 from Hana-Technology/feat/passkey-6-5b-backup-keep\x1fA backup\'s sign-in shows its passkey wallet\'s waiting removal (6-5b part 1, D1048)\n\x1e',
    'A removal in force is taken only on both providers\' word (re-review of PR 369, D1048, D1046)\x1f\x1e',
    'Merge pull request #360 from Hana-Technology/feat/identity-budget\x1f\n  Sign-in: the identity lookup\'s budget (D1040); the api D1 migration\n\x1e',
  ].join('');

  it('tags the deployed commit, pushes the tag (never --force), says both with git\'s output, before the OK line', async () => {
    const h = await harness([ENV, '--yes'], { git: { log: LOG } });
    expect(h.code).toBe(0);
    const name = `sandbox-dev-${today}`;
    expect(h.writes.map((w) => w.slice(0, 4))).toEqual([['ls-remote', '--tags', 'origin'], ['tag', '-a', name, HEAD], ['push', '--no-follow-tags', 'origin', `refs/tags/${name}:refs/tags/${name}`]]);
    expect(h.writes.flat().some((a) => a === '--force' || a === '-f' || a.startsWith('+'))).toBe(false);
    expect(h.out).toContain(`Deploy tag: made ${name} on ${HEAD.slice(0, 12)}: "sandbox-dev deploy ${today}: 3 pull requests merged since sandbox-dev-2026-12-02"`);
    expect(h.out).toContain(`Deploy tag: pushed to origin (git push origin ${name}):\n    To https://github.com/Hana-Technology/hana-id.git\n    * [new tag]         ${name} -> ${name}`);
    expect(h.out.indexOf('Deploy tag: made')).toBeLessThan(h.out.indexOf('OK: every piece'));
    expect(h.out).not.toContain('printed only');
  });

  it('drafts the message from the pull requests and decisions since the last tag (D numbers from D10; D1 is the database)', () => {
    const git = fakeGit({ log: LOG });
    const m = tagMessage(git, ENV, HEAD, `sandbox-dev-${today}`);
    expect(m.split('\n')).toEqual([
      `sandbox-dev deploy ${today}: 3 pull requests merged since sandbox-dev-2026-12-02`,
      '',
      'Decisions: D1040, D1046, D1048',
      '',
      'Pull requests since sandbox-dev-2026-12-02:',
      '- #372 Release next @ 54b91303 into develop (sandbox-dev deploy)',
      "- #369 A backup's sign-in shows its passkey wallet's waiting removal (6-5b part 1, D1048)",
      "- #360 Sign-in: the identity lookup's budget (D1040); the api D1 migration",
      '',
      `Tagged by deploy:env after every step and its check passed on ${HEAD}.`,
    ]);
    // The day's second deploy says so; no earlier tag: nothing to list.
    expect(tagMessage(git, ENV, HEAD, `sandbox-dev-${today}b`).split('\n')[0]).toBe(`sandbox-dev deploy ${today} (second): 3 pull requests merged since sandbox-dev-2026-12-02`);
    const first = tagMessage(fakeGit({ listed: [] }), ENV, HEAD, `sandbox-dev-${today}`, { skipVerify: 'hotfix' });
    expect(first).toContain(`sandbox-dev deploy ${today}: ${HEAD.slice(0, 12)} (no earlier sandbox-dev deploy tag to list the changes from)`);
    expect(first).toContain('Deployed WITHOUT a recorded verify --full pass (--skip-verify-check): hotfix');
  });

  it('a commit already tagged gets no new tag; a tag of the day already there is never moved: the next is …b, then …c', async () => {
    const tagged = await harness([ENV, '--yes'], { git: { tags: ['sandbox-dev-2026-12-02'], develop: OTHER } });
    expect(tagged.code).toBe(0);
    expect(tagged.out).toContain('Deploy tag: this commit is tagged sandbox-dev-2026-12-02 already; no new tag is made.');
    expect(tagged.writes).toEqual([]);
    const second = await harness([ENV, '--yes'], { git: { listed: [`sandbox-dev-${today}`] } });
    expect(second.writes[1]!.slice(0, 3)).toEqual(['tag', '-a', `sandbox-dev-${today}b`]);
    expect(nextDeployTag(fakeGit({ listed: [`sandbox-dev-${today}`, `sandbox-dev-${today}b`] }), ENV, T0)).toBe(`sandbox-dev-${today}c`);
    const all = ['', ...'bcdefghijklmnopqrstuvwxyz'].map((x) => `sandbox-dev-${today}${x}`);
    expect(nextDeployTag(fakeGit({ listed: all }), ENV, T0)).toBeNull();
    const full = deployTag({ git: fakeGit({ listed: all }), write: () => ({ status: 0, output: '' }), env: ENV, head: HEAD, now: T0 });
    expect(full.join('\n')).toContain('none made: every tag of the day');
    // A commit tagged with the day's second tag counts as tagged (and as deployable).
    const b = await harness([ENV, '--yes'], { git: { tags: [`sandbox-dev-2026-12-09b`], develop: OTHER } });
    expect(b.code).toBe(0);
    expect(b.out).toContain('commit:   6576104a9541ae2a3d5d6378f6b2f539d00ffcf3 (tag sandbox-dev-2026-12-09b)');
    expect(b.writes).toEqual([]);
  });

  it('a push that fails is said loudly with the command to run, and the deploy still passes; a tag that fails is not pushed', async () => {
    const push = await harness([ENV, '--yes'], { write: (a) => (a[0] === 'push' ? { status: 128, output: "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n" } : undefined) as never });
    expect(push.code).toBe(0);
    expect(push.out).toContain('!!! Deploy tag: made here, but the push to origin failed (exit 128). The deploy itself passed. git said:');
    expect(push.out).toContain("    fatal: could not read Username for 'https://github.com': terminal prompts disabled");
    expect(push.out).toContain(`  Push it yourself (never --force): git push origin sandbox-dev-${today}`);
    expect(push.out).toContain(`OK: every piece of ${ENV} runs`);
    const tag = await harness([ENV, '--yes'], { write: (a) => (a[0] === 'tag' ? { status: 128, output: 'fatal: no tag message?\n' } : undefined) as never });
    expect(tag.code).toBe(0);
    expect(tag.writes.map((w) => w[0])).toEqual(['ls-remote', 'tag']);
    expect(tag.out).toContain(`!!! Deploy tag: \`git tag -a sandbox-dev-${today}\` failed (exit 128); nothing was tagged or pushed.`);
    expect(tag.out).toContain(`  Tag it by hand: git tag -a sandbox-dev-${today} ${HEAD} -m "sandbox-dev deploy ${today}: 0 pull requests merged since sandbox-dev-2026-12-02"`);
  });

  it("reads origin's tags first (PR 381's review, L6): a name taken there is skipped; one on this commit is enough; origin unread: no tag", async () => {
    const SHA = 'a'.repeat(40);
    const lsRemote = (lines: string[]) => (a: string[]) => (a[0] === 'ls-remote' ? { status: 0, output: `${lines.join('\n')}\n` } : undefined) as never;
    const taken = await harness([ENV, '--yes'], { write: lsRemote([`${SHA}\trefs/tags/sandbox-dev-${today}`, `${OTHER}\trefs/tags/sandbox-dev-${today}^{}`]) });
    expect(taken.code).toBe(0);
    expect(taken.writes[1]!.slice(0, 3)).toEqual(['tag', '-a', `sandbox-dev-${today}b`]);
    const there = await harness([ENV, '--yes'], { write: lsRemote([`${SHA}\trefs/tags/sandbox-dev-${today}`, `${HEAD}\trefs/tags/sandbox-dev-${today}^{}`]) });
    expect(there.out).toContain(`Deploy tag: this commit is tagged sandbox-dev-${today} on origin already; no new tag is made`);
    expect(there.writes.map((w) => w[0])).toEqual(['ls-remote']);
    const unread = await harness([ENV, '--yes'], { write: (a) => (a[0] === 'ls-remote' ? { status: 128, output: 'fatal: unable to access\n' } : undefined) as never });
    expect(unread.code).toBe(0);
    expect(unread.out).toContain("!!! Deploy tag: none made: origin's tags could not be read");
    expect(unread.writes.map((w) => w[0])).toEqual(['ls-remote']);
  });

  it('takes a password out of a URL in git\'s output', () => {
    const lines = deployTag({ git: fakeGit(), write: (a) => ({ status: 0, output: a[0] === 'push' ? 'To https://x-access-token:ghs_abcdef@github.com/Hana-Technology/hana-id.git\n' : '' }), env: ENV, head: HEAD, now: T0 });
    expect(lines.join('\n')).toContain('    To https://github.com/Hana-Technology/hana-id.git');
    expect(lines.join('\n')).not.toContain('ghs_abcdef');
  });

  it('no tag after a failure, a dry run, or a run that left out the check of every piece', async () => {
    const failed = await harness([ENV, '--yes'], { respond: (c) => (c.argv.includes('@hana-id/console') && c.argv.includes('deploy') ? { code: 1, output: 'boom\n' } : undefined) });
    expect(failed.code).toBe(1);
    expect(failed.writes).toEqual([]);
    expect(failed.out).not.toContain('Deploy tag');
    const dry = await harness([ENV, '--dry-run']);
    expect(dry.writes).toEqual([]);
    const only = await harness([ENV, '--yes', '--only', 'api']);
    expect(only.code).toBe(0);
    expect(only.writes).toEqual([]);
    expect(only.out).toContain(`Deploy tag: none made: this run left out its check of every piece (step check)`);
    const resumed = await harness([ENV, '--yes', '--from', 'check']);
    expect(resumed.writes.map((w) => w[0])).toEqual(['ls-remote', 'tag', 'push']);
  });
});


describe('deploy:env: the run as events, for the run record (D1086)', () => {
  // PR 441's review, L6 and M1.
  it('an event hook that throws never stops the deploy', async () => {
    const h = await harness([ENV, '--yes'], {
      onEvent: () => {
        throw new Error('the hook broke');
      },
    });
    expect(h.code).toBe(0);
    expect(h.out).toContain('OK: every piece of sandbox-dev runs');
  });

  it('a log folder that cannot be made: the run goes on, its logs in a temp folder, said', async () => {
    let fell: string | undefined;
    const h = await harness([ENV, '--yes'], {
      logDir: () => {
        throw new Error('ENOTDIR: not a directory, mkdir .secrets/sandbox-dev/runs/x');
      },
    });
    try {
      expect(h.code).toBe(0);
      fell = /Logs: (\S+)/u.exec(h.out)?.[1];
      expect(fell?.startsWith(tmpdir())).toBe(true);
      expect(readdirSync(fell!)).toContain('summary.txt');
      expect(h.out).toContain(`!!! deploy run record: could not use .secrets/sandbox-dev/runs (ENOTDIR: not a directory`);
    } finally {
      if (fell) rmSync(fell, { recursive: true, force: true });
    }
  });

  it('a mistyped env (no manifest): no event, so no record', async () => {
    const h = await harness([ENV, '--yes'], { manifest: null });
    expect(h.code).toBe(1);
    expect(h.events).toEqual([]);
  });

  const types = (es: RunEvent[]) => es.map((e) => (e.type === 'step-started' || e.type === 'step-ended' ? `${e.type} ${e.step}${e.type === 'step-ended' ? ` ${e.verdict}` : ''}` : e.type));

  it('a pass: run-started, each step started and ended in order (skips ended as skip), the tag, run-ended pass', async () => {
    const h = await harness([ENV, '--yes']);
    expect(h.code).toBe(0);
    expect(h.events[0]).toEqual({ type: 'run-started', command: 'deploy:env', env: ENV, head: HEAD, flags: ['--yes'] });
    const t = types(h.events);
    expect(t.indexOf('step-started install')).toBeLessThan(t.indexOf('step-ended install pass'));
    expect(t.indexOf('step-ended files pass')).toBeLessThan(t.indexOf('step-started api'));
    expect(t.indexOf('step-ended watchdog pass')).toBeLessThan(t.indexOf('step-started check'));
    // Every step that ran has a start and a pass; a step's log is named as on disk.
    const ended = h.events.filter((e): e is Extract<RunEvent, { type: 'step-ended' }> => e.type === 'step-ended');
    expect(ended.filter((e) => e.verdict === 'pass').map((e) => e.step)).toEqual(h.events.filter((e) => e.type === 'step-started').map((e) => (e as { step: string }).step));
    expect(ended.find((e) => e.step === 'api')).toMatchObject({ kind: 'deploy', verdict: 'pass', log: expect.stringMatching(/^\d{2}-api\.log$/u) });
    expect(ended.find((e) => e.step === 'tree-clean')).not.toHaveProperty('log');
    expect(h.events.find((e) => e.type === 'tag')).toEqual({ type: 'tag', tag: expect.stringMatching(deployTagRe(ENV)), pushed: true });
    expect(h.events.at(-1)).toEqual({ type: 'run-ended', verdict: 'pass', exit: 0, deployed: [...DEPLOY_STEPS], partly: null, rollback: '0db0232781b3' });
    // No command's output in any event.
    expect(JSON.stringify(h.events)).not.toMatch(/Current Version ID|Uploaded hana-id|No migrations to apply/u);
  });

  it('a failed deploy: the step ends fail, and run-ended names it, what went out and the resume command printed', async () => {
    const h = await harness([ENV, '--yes'], { respond: (_c, shown) => (shown.endsWith('@hana-id/api run deploy') ? { code: 1, output: 'boom\n' } : undefined) });
    expect(h.code).toBe(1);
    expect(h.events.find((e) => e.type === 'step-ended' && e.step === 'api')).toMatchObject({ verdict: 'fail', why: 'exit 1' });
    expect(h.events.at(-1)).toEqual({ type: 'run-ended', verdict: 'fail', exit: 1, failedAt: 'api', why: 'exit 1', resume: `corepack pnpm deploy:env ${ENV} --from api`, deployed: ['files'], partly: 'api', rollback: '0db0232781b3' });
    expect(h.out).toContain(`  corepack pnpm deploy:env ${ENV} --from api`);
    expect(h.events.some((e) => e.type === 'tag')).toBe(false);
  });

  it('refused before anything runs: run-started and run-ended refused, nothing else', async () => {
    const h = await harness([ENV, '--yes'], { git: { status: () => ' M x.ts\n' } });
    expect(h.code).toBe(1);
    expect(types(h.events)).toEqual(['run-started', 'run-ended']);
    expect(h.events[1]).toMatchObject({ type: 'run-ended', verdict: 'refused', exit: 1, why: expect.stringContaining('uncommitted') });
  });

  it('the question: waiting, then stopped on another answer', async () => {
    const h = await harness([ENV], { answer: 'nope' });
    expect(h.code).toBe(1);
    expect(types(h.events)).toEqual(['run-started', 'waiting', 'run-ended']);
    expect(h.events[1]).toEqual({ type: 'waiting', for: 'env-name' });
    expect(h.events[2]).toMatchObject({ verdict: 'stopped' });
  });

  it('a dry run leaves no events', async () => {
    const h = await harness([ENV, '--dry-run']);
    expect(h.code).toBe(0);
    expect(h.events).toEqual([]);
  });

  it('without onEvent the run is the same: same commands, same lines', async () => {
    const a = await harness([ENV, '--yes']);
    const b = await harness([ENV, '--yes'], { noEvents: true });
    expect(b.ran).toEqual(a.ran);
    expect(b.out.replaceAll(b.logDir, '<logs>')).toEqual(a.out.replaceAll(a.logDir, '<logs>'));
  });

  it('tagEvent reads deployTag\'s lines', () => {
    expect(tagEvent(['Deploy tag: made sandbox-dev-2026-12-16 on 6576104a9541: "x"', 'Deploy tag: pushed to origin (git push origin sandbox-dev-2026-12-16):'])).toEqual({ type: 'tag', tag: 'sandbox-dev-2026-12-16', pushed: true });
    expect(tagEvent(['Deploy tag: made sandbox-dev-2026-12-16b on 6576104a9541: "x"', '!!! Deploy tag: made here, but the push to origin failed (exit 1). The deploy itself passed. git said:'])).toEqual({ type: 'tag', tag: 'sandbox-dev-2026-12-16b', pushed: false, why: 'made here, but the push to origin failed' });
    expect(tagEvent(['Deploy tag: this commit is tagged sandbox-dev-2026-12-15 already; no new tag is made.'])).toEqual({ type: 'tag', tag: 'sandbox-dev-2026-12-15', pushed: false });
    expect(tagEvent(['Deploy tag: this commit is tagged sandbox-dev-2026-12-15, sandbox-dev-2026-12-15b on origin already; no new tag is made (git fetch origin --tags to see it here).'])).toEqual({ type: 'tag', tag: 'sandbox-dev-2026-12-15', pushed: true });
    expect(tagEvent(["!!! Deploy tag: none made: origin's tags could not be read"])).toEqual({ type: 'tag', tag: null, pushed: false, why: "Deploy tag: none made: origin's tags could not be read" });
  });
});
