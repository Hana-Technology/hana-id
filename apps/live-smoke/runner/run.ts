// The run: per engine, its kept profile, the test calls page, sign-in when the page is signed out, then every check
// the budget lets start. Engines run side by side, each starting `staggerMs` after the one before (so two windows
// don't hit one provider in the same second). No check is retried here: a check that may retry (only on a provider
// timeout or 5xx, `mayRetry`) does so itself, inside its planned calls.
import type { BrowserContext, BrowserContextOptions, Page } from '@playwright/test';
import { Budget } from './budget.ts';
import type { CheckContext, SmokeCheck } from './checks.ts';
import { browserTypeOf, type EngineName } from './engines.ts';
import * as inPage from './in-page.ts';
import { RequestLedger } from './ledger.ts';
import type { SmokeOrigins } from './origins.ts';
import { SERVER_ID_HEADER } from './page-server.ts';
import type { CheckResult } from './report.ts';
import type { SignIn } from './signin-seam.ts';
import { classify, type Verdict } from './verdicts.ts';

/**
 * Every context's fixed options: no video, no HAR, no trace and no screencast are ever started (a recording of the
 * sign-in would hold the code and the session). Frozen, and handed to the sign-in step as they were used.
 */
export const SMOKE_CONTEXT_OPTIONS: Readonly<BrowserContextOptions> = Object.freeze({ acceptDownloads: false, serviceWorkers: 'allow' as const });

export type ContextOptions = Readonly<BrowserContextOptions & { headless: boolean }>;

export const contextOptionsFor = (headless: boolean): ContextOptions => Object.freeze({ ...SMOKE_CONTEXT_OPTIONS, headless });

export type Launch = (engine: EngineName, profileDir: string, options: ContextOptions) => Promise<BrowserContext>;

/**
 * Debug switches: Playwright's logging (any DEBUG pattern can match its `pw:` namespaces, `*` included, and `pw:api`
 * prints typed values) or its inspector would show the sign-in. Sign-in refuses to run under any of them.
 */
export function debugFlagsSet(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.PWDEBUG) return 'PWDEBUG is set';
  if (env.DEBUG) return 'DEBUG is set';
  if (env.DEBUG_FILE) return 'DEBUG_FILE is set';
  if (env.NODE_DEBUG) return 'NODE_DEBUG is set';
  return null;
}

export interface RunOptions {
  origins: SmokeOrigins;
  engines: readonly EngineName[];
  checks: readonly SmokeCheck[];
  signIn: SignIn;
  /** The page's URL (the page server's origin, then `/`). */
  pageUrl: string;
  /** The page server's mark (PageServer.id): a page answered without it is another server's, and nothing runs. */
  pageServerId?: string;
  /** The engine's kept profile folder. */
  profileDirOf(engine: EngineName): string;
  budget: Budget;
  launch?: Launch;
  headless?: boolean;
  staggerMs?: number;
  signInTimeoutMs?: number;
  pageTimeoutMs?: number;
  log?(line: string): void;
  /** How long a `signed-out` must stay before it counts (a kept session may read signed out for a moment). */
  settleMs?: number;
  /** The environment read for the debug switches (tests pass their own). */
  env?: NodeJS.ProcessEnv;
}

export interface RunOutcome {
  results: CheckResult[];
  ledger: RequestLedger;
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message.split('\n')[0] ?? e.name : String(e)).slice(0, 200);

/**
 * An error's first line for the report and the console, with anything that could be a credential taken out: a
 * bearer token, a JWT, and any 6-digit number (a sign-in code).
 */
export const redactedError = (e: unknown): string =>
  errorText(e)
    .replace(/bearer\s+[^\s"',;]+/giu, 'Bearer [redacted]')
    .replace(/eyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/gu, '[redacted]')
    .replace(/(?<!\d)\d{6}(?!\d)/gu, '[redacted]');

export const defaultLaunch: Launch = (engine, dir, options) => browserTypeOf(engine).launchPersistentContext(dir, { ...options });

const stateOf = async (page: Page): Promise<string> => (await page.locator('body').getAttribute('data-state')) ?? '';

/**
 * The page's state once it has loaded the client: `signed-in`, `error`, or a `signed-out` that stayed so for
 * `settleMs` (a kept session restoring may read signed out for a moment; signing in then would spend a code).
 */
async function settledState(page: Page, timeoutMs: number, settleMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await page.waitForFunction(inPage.pageLoaded, undefined, { timeout: Math.max(1, deadline - Date.now()) });
    const state = await stateOf(page);
    if (state !== 'signed-out') return state;
    if (settleMs > 0) await page.waitForTimeout(settleMs);
    if ((await stateOf(page)) === 'signed-out') return 'signed-out';
    if (Date.now() > deadline) throw new Error('the page state never settled');
  }
}

export async function runSmoke(o: RunOptions): Promise<RunOutcome> {
  const log = o.log ?? (() => {});
  const ledger = new RequestLedger({ sink: o.budget, inspectHosts: o.origins.providerHosts });
  const launch = o.launch ?? defaultLaunch;
  const contextOptions = contextOptionsFor(o.headless ?? false);
  const pageOrigin = new URL(o.pageUrl).origin;
  const stagger = o.staggerMs ?? 5_000;

  const runEngine = async (engine: EngineName, index: number): Promise<CheckResult[]> => {
    if (index > 0) await new Promise((r) => setTimeout(r, stagger * index));
    const checks = o.checks.filter((c) => !c.engines || c.engines.includes(engine));
    const all = (verdict: Verdict, ms = 0): CheckResult[] => checks.map((c) => ({ check: c.id, engine, verdict, ms }));
    let context: BrowserContext;
    try {
      context = await launch(engine, o.profileDirOf(engine), contextOptions);
    } catch (e) {
      return all({ kind: 'harness', reason: `${engine} did not start: ${redactedError(e)}` });
    }
    try {
      ledger.attach(context);
      const page = context.pages()[0] ?? (await context.newPage());
      try {
        const res = await page.goto(o.pageUrl);
        if (o.pageServerId !== undefined && res?.headers()[SERVER_ID_HEADER] !== o.pageServerId) return all({ kind: 'harness', reason: `${pageOrigin} was answered by another server, not the run's own page` });
      } catch (e) {
        return all({ kind: 'harness', reason: `the test calls page did not load: ${redactedError(e)}` });
      }
      let state: string;
      try {
        state = await settledState(page, o.pageTimeoutMs ?? 30_000, o.settleMs ?? 1_500);
      } catch {
        return all({ kind: 'ours', reason: 'the test calls page never finished loading the client' });
      }
      if (state === 'error') return all({ kind: 'ours', reason: 'the test calls page could not start the client' });
      if (state === 'signed-out') {
        const debug = debugFlagsSet(o.env);
        if (debug) return all({ kind: 'harness', reason: `sign-in refused: ${debug} (Playwright's debug output would show the sign-in)` });
        // Sign-in reads NEAR through the vault (counted live by the ledger, like every request). It doesn't start when
        // every NEAR host is already at its cap or has refused us; a cap reached during it stops only what follows.
        const near = o.origins.nearHosts.map((h) => o.budget.deny({ [h]: 1 }));
        const blocked = near.length > 0 && near.every((d) => d !== null) ? near[0] : null;
        if (blocked) return all({ kind: 'not-run-budget', host: blocked.host, reason: `sign-in not started: ${blocked.detail}` });
        log(`${engine}: signed out, signing in`);
        const t0 = Date.now();
        const timeoutMs = o.signInTimeoutMs ?? 180_000;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const res = await Promise.race([
          o.signIn(page, { env: o.origins.env, engine, origins: o.origins, vaultOrigin: o.origins.vaultOrigin, pageOrigin, contextOptions, budget: o.budget, timeoutMs, log }).catch((e: unknown) => ({ ok: false as const, verdict: { kind: 'harness' as const, reason: 'the sign-in step threw (its error is not reported: it may hold a code or a token)' } })),
          new Promise<{ ok: false; verdict: Verdict & { kind: 'harness' } }>((r) => {
            timer = setTimeout(() => r({ ok: false, verdict: { kind: 'harness', reason: `sign-in took over ${timeoutMs / 1000} s` } }), timeoutMs);
          }),
        ]).finally(() => clearTimeout(timer));
        if (!res.ok) return all(res.verdict, Date.now() - t0);
        const shown = ((await page.locator('[data-address]').textContent()) ?? '').trim();
        if ((await page.locator('body').getAttribute('data-state')) !== 'signed-in' || shown.toLowerCase() !== res.address.toLowerCase()) {
          return all({ kind: 'ours', reason: 'sign-in reported success but the page is not signed in as that wallet' }, Date.now() - t0);
        }
      }
      const results: CheckResult[] = [];
      for (const check of checks) {
        const denial = o.budget.deny(check.uses?.(o.origins) ?? {});
        if (denial) {
          results.push({ check: check.id, engine, verdict: { kind: 'not-run-budget', host: denial.host, reason: denial.detail }, ms: 0 });
          continue;
        }
        const t0 = Date.now();
        const ctx: CheckContext = { page, engine, origins: o.origins, ledger, budget: o.budget, log };
        const seen = ledger.mark();
        let verdict: Verdict;
        try {
          verdict = await check.run(ctx);
        } catch (e) {
          // What the ledger saw meanwhile still counts: a Worker's 5xx or a provider's refusal is the likelier cause.
          const threw = `the check threw: ${redactedError(e)}`;
          const seenV = classify({ responses: seen.responses(), failures: seen.failures(), ourHosts: o.origins.ourHosts, providerHosts: o.origins.providerHosts, expectationMet: true, expectation: '' });
          verdict = seenV.kind === 'ours' || seenV.kind === 'provider' ? { ...seenV, reason: `${seenV.reason}; ${threw}` } : { kind: 'harness', reason: threw };
        }
        log(`${engine} ${check.id}: ${verdict.kind}`);
        results.push({ check: check.id, engine, verdict, ms: Date.now() - t0 });
      }
      return results;
    } finally {
      await context.close().catch(() => {});
    }
  };

  const results = (await Promise.all(o.engines.map((e, i) => runEngine(e, i)))).flat();
  return { results, ledger };
}
