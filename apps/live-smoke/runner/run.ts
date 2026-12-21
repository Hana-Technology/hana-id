// The run: per engine, its kept profile, the test calls page, sign-in when the page is signed out, then every check
// the budget lets start. Engines run side by side, each starting `staggerMs` after the one before (so two windows
// don't hit one provider in the same second). No check is retried here: a check that may retry (only on a provider
// timeout or 5xx, `mayRetry`) does so itself, inside its planned calls.
import type { BrowserContext, Page } from '@playwright/test';
import { Budget } from './budget.ts';
import type { CheckContext, SmokeCheck } from './checks.ts';
import { browserTypeOf, type EngineName } from './engines.ts';
import { RequestLedger } from './ledger.ts';
import type { SmokeOrigins } from './origins.ts';
import type { CheckResult } from './report.ts';
import type { SignIn } from './signin-seam.ts';
import type { Verdict } from './verdicts.ts';

export type Launch = (engine: EngineName, profileDir: string) => Promise<BrowserContext>;

export interface RunOptions {
  origins: SmokeOrigins;
  engines: readonly EngineName[];
  checks: readonly SmokeCheck[];
  signIn: SignIn;
  /** The page's origin (the page server's). */
  pageUrl: string;
  /** The engine's kept profile folder. */
  profileDirOf(engine: EngineName): string;
  budget: Budget;
  launch?: Launch;
  headless?: boolean;
  staggerMs?: number;
  signInTimeoutMs?: number;
  pageTimeoutMs?: number;
  log?(line: string): void;
}

export interface RunOutcome {
  results: CheckResult[];
  ledger: RequestLedger;
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message.split('\n')[0] ?? e.name : String(e)).slice(0, 200);

export const defaultLaunch = (headless: boolean): Launch => (engine, dir) => browserTypeOf(engine).launchPersistentContext(dir, { headless });

/** The page's state once it has loaded the client: `signed-out`, `signed-in` or `error`. */
async function settledState(page: Page, timeoutMs: number): Promise<string> {
  await page.waitForFunction(() => {
    const s = document.body?.getAttribute('data-state');
    return s === 'signed-out' || s === 'signed-in' || s === 'error';
  }, undefined, { timeout: timeoutMs });
  return (await page.locator('body').getAttribute('data-state')) ?? '';
}

export async function runSmoke(o: RunOptions): Promise<RunOutcome> {
  const log = o.log ?? (() => {});
  const ledger = new RequestLedger({ sink: o.budget, inspectHosts: o.origins.providerHosts });
  const launch = o.launch ?? defaultLaunch(o.headless ?? false);
  const stagger = o.staggerMs ?? 5_000;

  const runEngine = async (engine: EngineName, index: number): Promise<CheckResult[]> => {
    if (index > 0) await new Promise((r) => setTimeout(r, stagger * index));
    const checks = o.checks.filter((c) => !c.engines || c.engines.includes(engine));
    const all = (verdict: Verdict, ms = 0): CheckResult[] => checks.map((c) => ({ check: c.id, engine, verdict, ms }));
    let context: BrowserContext;
    try {
      context = await launch(engine, o.profileDirOf(engine));
    } catch (e) {
      return all({ kind: 'harness', reason: `${engine} did not start: ${errorText(e)}` });
    }
    try {
      ledger.attach(context);
      const page = context.pages()[0] ?? (await context.newPage());
      try {
        await page.goto(o.pageUrl);
      } catch (e) {
        return all({ kind: 'harness', reason: `the test calls page did not load: ${errorText(e)}` });
      }
      let state: string;
      try {
        state = await settledState(page, o.pageTimeoutMs ?? 30_000);
      } catch {
        return all({ kind: 'ours', reason: 'the test calls page never finished loading the client' });
      }
      if (state === 'error') return all({ kind: 'ours', reason: 'the test calls page could not start the client' });
      if (state === 'signed-out') {
        log(`${engine}: signed out, signing in`);
        const t0 = Date.now();
        const timeoutMs = o.signInTimeoutMs ?? 180_000;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const res = await Promise.race([
          o.signIn(page, { env: o.origins.env, engine, origins: o.origins, timeoutMs, log }).catch((e: unknown) => ({ ok: false as const, verdict: { kind: 'harness' as const, reason: `sign-in threw: ${errorText(e)}` } })),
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
        let verdict: Verdict;
        try {
          verdict = await check.run(ctx);
        } catch (e) {
          verdict = { kind: 'harness', reason: `the check threw: ${errorText(e)}` };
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
