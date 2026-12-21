// The live smoke test's runner (docs/operations.md "Live smoke test"). Started by a person, never on a schedule:
//   HANA_LIVE_SMOKE_PUBLISHABLE_KEY=pk_test_… corepack pnpm --filter @hana-id/live-smoke smoke:live sandbox-dev
// Exit codes: verdicts.ts EXIT.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv } from '@hana-id/env';
import { Budget, capsFor, readBudgetFile } from './budget.ts';
import { defaultChecks } from './checks/index.ts';
import { parseArgs, USAGE } from './cli.ts';
import { cooldownCheck, markStart, readLastStart } from './cooldown.ts';
import { smokeOrigins } from './origins.ts';
import { buildRunPage, RUN_PAGE_DIR } from './page-build.ts';
import { startPageServer, type PageServer } from './page-server.ts';
import { profileDir, profilesRoot, REPO_ROOT } from './profiles.ts';
import { REPORTS_DIR, summaryLine, writeReport } from './report.ts';
import { runSmoke } from './run.ts';
import { NO_SIGN_IN, type SignIn } from './signin-seam.ts';
import { EXIT, exitCodeFor } from './verdicts.ts';

const SIGNIN_MODULE = new URL('./signin/index.ts', import.meta.url);

async function signInHelper(): Promise<SignIn> {
  if (!existsSync(SIGNIN_MODULE)) return NO_SIGN_IN;
  const mod = (await import(SIGNIN_MODULE.href)) as { signIn?: SignIn };
  if (typeof mod.signIn !== 'function') throw new Error('runner/signin/index.ts must export signIn');
  return mod.signIn;
}

/** Warns when `pnpm verify` holds its lock: the window checks are timed, and a loaded machine fails them. */
async function warnIfVerifyRuns(): Promise<void> {
  try {
    const path = join(REPO_ROOT, 'scripts', 'verify-lock.mjs');
    const { lockDir } = (await import(path)) as { lockDir(root: string): string | null };
    const dir = lockDir(REPO_ROOT);
    if (dir && existsSync(join(dir, 'lock'))) console.warn('warning: pnpm verify is running (its lock is held): timed checks may fail; better to wait');
  } catch {
    // no lock module: nothing to warn about
  }
}

async function main(): Promise<number> {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    return EXIT.refused;
  }
  console.log('Not while timed sign-ins are being measured: this run makes real sign-in and provider calls from this network.');
  let origins;
  let budgetFile;
  try {
    origins = smokeOrigins(loadEnv(args.env));
    budgetFile = readBudgetFile();
  } catch (e) {
    console.error((e as Error).message);
    return EXIT.refused;
  }
  const stamp = join(REPORTS_DIR, `.last-run-${args.env}.json`);
  const now = Date.now();
  const cool = cooldownCheck(readLastStart(stamp), now, budgetFile.cooldownMinutes, args.force);
  if (!cool.ok) {
    console.error(`live smoke ${args.env}: the last run started ${new Date(cool.lastStartMs).toISOString()}; wait ${Math.ceil(cool.waitMs / 60_000)} min more (--force overrides, and the report says so)`);
    return EXIT.refused;
  }
  await warnIfVerifyRuns();
  let server: PageServer;
  try {
    await buildRunPage(args.env);
    server = await startPageServer(RUN_PAGE_DIR);
  } catch (e) {
    console.error(`live smoke ${args.env}: the test calls page: ${(e as Error).message}`);
    return EXIT.refused;
  }
  markStart(stamp, now);
  const checks = defaultChecks().select(args.checks);
  const budget = new Budget(capsFor(origins, budgetFile));
  const root = profilesRoot(args.env);
  try {
    const out = await runSmoke({
      origins,
      engines: args.engines,
      checks,
      signIn: await signInHelper(),
      pageUrl: `${server.origin}/`,
      profileDirOf: (engine) => profileDir(root, engine),
      budget,
      headless: args.headless,
      log: (line) => console.log(line),
    });
    const over = budget.overCap();
    const notes = [
      ...(cool.forced ? ['The cool-down was overridden with --force.'] : []),
      ...(over.length ? [`Over the budget: ${over.join(', ')} (a check used more calls than it planned).`] : []),
      ...budget.table().filter((b) => b.refused).map((b) => `${b.host} refused us (${b.refused}): real sign-ins from this network may be affected too.`),
    ];
    const report = { env: args.env, startedAt: new Date(now).toISOString(), durationMs: Date.now() - now, forced: cool.forced, engines: args.engines, results: out.results, hosts: out.ledger.hosts(), budget: budget.table(), notes };
    const path = writeReport(report);
    console.log(`${summaryLine(report)}: ${path}`);
    return exitCodeFor(out.results.map((r) => r.verdict));
  } finally {
    await server.close();
  }
}

process.exitCode = await main();
