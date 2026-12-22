// runSmoke with a fake browser: the flow around the checks (start, page state, sign-in, budget, a throwing check).
import { describe, expect, it } from 'vitest';
import type { BrowserContext, Page } from '@playwright/test';
import { Budget } from '../budget.ts';
import type { SmokeCheck } from '../checks.ts';
import { debugFlagsSet, redactedError, runSmoke, SMOKE_CONTEXT_OPTIONS, type RunOptions } from '../run.ts';
import { SERVER_ID_HEADER } from '../page-server.ts';
import { NO_SIGN_IN, type SignIn } from '../signin-seam.ts';
import { ORIGINS } from './fixtures.ts';
import { PLANNED_CALLS, previewChecks } from '../checks/preview.ts';

function fakeBrowser(initial: string, after: { state: string; address: string } = { state: 'signed-in', address: '0xabc' }, onWait?: (attrs: { state: string; address: string }) => void) {
  const attrs = { state: initial, address: initial === 'signed-in' ? '0xabc' : '' };
  let closed = 0;
  const page = {
    goto: async () => ({ headers: () => ({ [SERVER_ID_HEADER]: 'mine' }) }),
    waitForFunction: async () => null,
    waitForTimeout: async () => {
      if (onWait) onWait(attrs);
    },
    locator: (sel: string) => ({
      getAttribute: async () => (sel === 'body' ? attrs.state : null),
      textContent: async () => (sel === '[data-address]' ? attrs.address : null),
    }),
  } as unknown as Page;
  const context = { on: () => context, pages: () => [page], newPage: async () => page, close: async () => void closed++ } as unknown as BrowserContext;
  return { context, page, signedIn: () => Object.assign(attrs, after), closed: () => closed };
}

const passing = (id: string, extra: Partial<SmokeCheck> = {}): SmokeCheck => ({ id, title: id, run: async () => ({ kind: 'passed' }), ...extra });

const opts = (o: Partial<RunOptions>): RunOptions => ({
  origins: ORIGINS,
  engines: ['chromium'],
  checks: [passing('a')],
  signIn: NO_SIGN_IN,
  pageUrl: 'http://localhost:5176/',
  profileDirOf: () => '/nowhere',
  budget: new Budget(new Map([['sep-two.test', 2]])),
  staggerMs: 0,
  settleMs: 0,
  env: {},
  ...o,
});

describe('runSmoke', () => {
  it('a signed-in profile: no sign-in, every check runs, the context is closed', async () => {
    const b = fakeBrowser('signed-in');
    let signIns = 0;
    const out = await runSmoke(opts({ launch: async () => b.context, signIn: async () => (signIns++, { ok: true, address: '0xabc' }), checks: [passing('a'), passing('b')] }));
    expect(out.results.map((r) => [r.check, r.verdict.kind])).toEqual([['a', 'passed'], ['b', 'passed']]);
    expect(signIns).toBe(0);
    expect(b.closed()).toBe(1);
  });

  it('a page another server answered: the harness\'s, and nothing signs in or runs', async () => {
    let ran = 0;
    const checks = [passing('a', { run: async () => (ran++, { kind: 'passed' }) })];
    const signIn: SignIn = async () => (ran++, { ok: true, address: '0xabc' });
    const out = await runSmoke(opts({ launch: async () => fakeBrowser('signed-out').context, checks, signIn, pageServerId: 'not-mine' }));
    expect(out.results[0]?.verdict).toEqual({ kind: 'harness', reason: "http://localhost:5176 was answered by another server, not the run's own page" });
    expect(ran).toBe(0);
    const own = await runSmoke(opts({ launch: async () => fakeBrowser('signed-in').context, checks, pageServerId: 'mine' }));
    expect(own.results[0]?.verdict.kind).toBe('passed');
  });

  it('signed out: the seam signs in, then the checks run', async () => {
    const b = fakeBrowser('signed-out');
    const signIn: SignIn = async (_page, ctx) => {
      expect(ctx).toMatchObject({ env: 'sandbox-x', engine: 'chromium', vaultOrigin: 'https://vault.ours.test', pageOrigin: 'http://localhost:5176', contextOptions: { headless: false } });
      expect(ctx.budget.take('sep-two.test')).toBe(true);
      b.signedIn();
      return { ok: true, address: '0xABC' };
    };
    const out = await runSmoke(opts({ launch: async () => b.context, signIn }));
    expect(out.results.map((r) => r.verdict.kind)).toEqual(['passed']);
  });

  it('signed out with no helper: every check is owed by hand', async () => {
    const b = fakeBrowser('signed-out');
    const out = await runSmoke(opts({ launch: async () => b.context, checks: [passing('a'), passing('b')] }));
    expect(out.results.map((r) => r.verdict.kind)).toEqual(['owed-by-hand', 'owed-by-hand']);
  });

  it('a sign-in that claims success while the page disagrees is ours; one that fails passes its verdict on', async () => {
    const b = fakeBrowser('signed-out');
    let out = await runSmoke(opts({ launch: async () => b.context, signIn: async () => ({ ok: true, address: '0xabc' }) }));
    expect(out.results[0]?.verdict).toMatchObject({ kind: 'ours', reason: expect.stringContaining('not signed in') });
    out = await runSmoke(opts({ launch: async () => fakeBrowser('signed-out').context, signIn: async () => ({ ok: false, verdict: { kind: 'provider', host: 'mail.test', cause: 'slow-or-down', reason: 'no mail' } }) }));
    expect(out.results[0]?.verdict).toMatchObject({ kind: 'provider', host: 'mail.test' });
  });

  it('a sign-in that hangs past its time is the harness\'s', async () => {
    const out = await runSmoke(opts({ launch: async () => fakeBrowser('signed-out').context, signIn: () => new Promise(() => {}), signInTimeoutMs: 20 }));
    expect(out.results[0]?.verdict).toMatchObject({ kind: 'harness', reason: expect.stringContaining('sign-in took over') });
  });

  it('a browser that does not start is the harness\'s; a page in its error state is ours', async () => {
    let out = await runSmoke(opts({ launch: async () => Promise.reject(new Error('no browser\nstack')) }));
    expect(out.results[0]?.verdict).toEqual({ kind: 'harness', reason: 'chromium did not start: no browser' });
    out = await runSmoke(opts({ launch: async () => fakeBrowser('error').context }));
    expect(out.results[0]?.verdict.kind).toBe('ours');
  });

  it('the budget: a check over a cap or on a refused host is not run; the next one still is', async () => {
    const budget = new Budget(new Map([['sep-two.test', 2]]));
    budget.spend('sep-two.test');
    const out = await runSmoke(opts({ budget, launch: async () => fakeBrowser('signed-in').context, checks: [passing('big', { uses: () => ({ 'sep-two.test': 2 }) }), passing('small', { uses: () => ({ 'sep-two.test': 1 }) })] }));
    expect(out.results.map((r) => r.verdict.kind)).toEqual(['not-run-budget', 'passed']);
    budget.refuse('sep-two.test', 'HTTP 429');
    const again = await runSmoke(opts({ budget, launch: async () => fakeBrowser('signed-in').context, checks: [passing('small', { uses: () => ({ 'sep-two.test': 0 }) })] }));
    expect(again.results[0]?.verdict).toMatchObject({ kind: 'not-run-budget', reason: expect.stringContaining('refused') });
  });

  it('the send to yourself, after its chain’s first two windows used their whole plan, is not run and opens no window', async () => {
    const real = previewChecks.find((c) => c.id === 'self-send-11155111')!;
    const hosts = ORIGINS.previewHosts['11155111']!;
    const budget = new Budget(new Map(hosts.map((h) => [h, 12])));
    for (const h of hosts) for (let i = 0; i < PLANNED_CALLS['unknown-call'] + PLANNED_CALLS['plain-send']; i++) budget.spend(h);
    let opened = 0;
    const spy: SmokeCheck = { ...real, run: async (ctx) => (opened++, real.run(ctx)) };
    const out = await runSmoke(opts({ budget, launch: async () => fakeBrowser('signed-in').context, checks: [spy] }));
    expect(out.results[0]?.verdict).toMatchObject({ kind: 'not-run-budget', host: hosts[0], reason: expect.stringContaining('10 of 12 calls spent, this check needs 4') });
    expect(opened).toBe(0);
    // With what the first two really used on the local stack (3 and 2 a provider), it runs.
    const light = new Budget(new Map(hosts.map((h) => [h, 12])));
    for (const h of hosts) for (let i = 0; i < 5; i++) light.spend(h);
    expect(light.deny(real.uses!(ORIGINS))).toBeNull();
  });

  it('a check that throws is the harness\'s, and the run goes on', async () => {
    const out = await runSmoke(opts({ launch: async () => fakeBrowser('signed-in').context, checks: [passing('boom', { run: async () => Promise.reject(new Error('selector gone')) }), passing('b')] }));
    expect(out.results.map((r) => r.verdict)).toEqual([{ kind: 'harness', reason: 'the check threw: selector gone' }, { kind: 'passed' }]);
  });

  it('a check that throws after a Worker of ours answered 5xx: ours, with both', async () => {
    const handlers: Record<string, (r: object) => void> = {};
    const b = fakeBrowser('signed-in');
    Object.assign(b.context, { on: (name: string, f: (r: object) => void) => ((handlers[name] = f), b.context) });
    const request = { url: () => 'https://auth.ours.test/approve', response: async () => ({ status: () => 500 }) };
    const boom = async () => {
      handlers.request!(request);
      handlers.requestfinished!(request);
      await new Promise((r) => setTimeout(r, 5));
      throw new Error('selector gone');
    };
    const out = await runSmoke(opts({ launch: async () => b.context, checks: [passing('boom', { run: boom })] }));
    expect(out.results[0]?.verdict).toEqual({ kind: 'ours', reason: 'auth.ours.test answered HTTP 500; the check threw: selector gone' });
  });

  it('a check limited to other engines is skipped', async () => {
    const out = await runSmoke(opts({ launch: async () => fakeBrowser('signed-in').context, checks: [passing('a', { engines: [] }), passing('b')] }));
    expect(out.results.map((r) => r.check)).toEqual(['b']);
  });

  it('launches every context with the fixed options: never a video, a HAR, a trace or a screencast', async () => {
    const seen: object[] = [];
    await runSmoke(opts({ headless: true, launch: async (_e, _d, options) => (seen.push(options), fakeBrowser('signed-in').context) }));
    expect(seen).toEqual([{ ...SMOKE_CONTEXT_OPTIONS, headless: true }]);
    for (const k of ['recordVideo', 'recordHar', 'tracesDir']) expect(seen[0]).not.toHaveProperty(k);
    expect(Object.isFrozen(SMOKE_CONTEXT_OPTIONS)).toBe(true);
  });

  it('refuses to sign in under Playwright\'s debug switches', async () => {
    for (const v of ['*', 'pw*', 'pw:api', 'vite:*']) expect(debugFlagsSet({ DEBUG: v }), v).toBe('DEBUG is set');
    expect(debugFlagsSet({ PWDEBUG: '1' })).toBe('PWDEBUG is set');
    expect(debugFlagsSet({ DEBUG_FILE: '/tmp/x' })).toBe('DEBUG_FILE is set');
    expect(debugFlagsSet({ NODE_DEBUG: 'http' })).toBe('NODE_DEBUG is set');
    expect(debugFlagsSet({})).toBeNull();
    expect(debugFlagsSet({ DEBUG: '' })).toBeNull();
    let signIns = 0;
    const out = await runSmoke(opts({ env: { DEBUG: 'pw:browser' }, launch: async () => fakeBrowser('signed-out').context, signIn: async () => (signIns++, { ok: true, address: '0xabc' }) }));
    expect(out.results[0]?.verdict).toMatchObject({ kind: 'harness', reason: expect.stringContaining('sign-in refused') });
    expect(signIns).toBe(0);
  });

  it('a signed-out that turns signed-in while it settles (a kept session restoring) signs nobody in', async () => {
    let signIns = 0;
    const b = fakeBrowser('signed-out', undefined, (attrs) => Object.assign(attrs, { state: 'signed-in', address: '0xabc' }));
    const out = await runSmoke(opts({ settleMs: 10, launch: async () => b.context, signIn: async () => (signIns++, { ok: true, address: '0xabc' }) }));
    expect(out.results.map((r) => r.verdict.kind)).toEqual(['passed']);
    expect(signIns).toBe(0);
  });

  it('signed in as another wallet than the sign-in step reported: ours', async () => {
    const b = fakeBrowser('signed-out', { state: 'signed-in', address: '0xother' });
    const out = await runSmoke(opts({ launch: async () => b.context, signIn: async () => (b.signedIn(), { ok: true, address: '0xabc' }) }));
    expect(out.results[0]?.verdict).toMatchObject({ kind: 'ours', reason: expect.stringContaining('not signed in as that wallet') });
  });

  it('a sign-in step that throws is reported with a fixed phrase, never its error', async () => {
    const out = await runSmoke(opts({ launch: async () => fakeBrowser('signed-out').context, signIn: async () => Promise.reject(new Error('code 123456 for Bearer abc.def')) }));
    expect(out.results[0]?.verdict).toEqual({ kind: 'harness', reason: 'the sign-in step threw (its error is not reported: it may hold a code or a token)' });
  });

  it('a check that throws keeps its first line, with tokens and 6-digit numbers taken out', async () => {
    const out = await runSmoke(opts({ launch: async () => fakeBrowser('signed-in').context, checks: [passing('boom', { run: async () => Promise.reject(new Error('fill 654321 with Bearer sk.abc failed; jwt eyJhbGciOi.eyJzdWIi.sig\nsecond line')) })] }));
    expect(out.results[0]?.verdict).toEqual({ kind: 'harness', reason: 'the check threw: fill [redacted] with Bearer [redacted] failed; jwt [redacted]' });
    expect(redactedError(new Error('timeout 30000ms, port 1234567'))).toBe('timeout 30000ms, port 1234567');
  });

  it('does not start a sign-in when every NEAR host is at its cap or refused', async () => {
    const budget = new Budget(new Map(ORIGINS.nearHosts.map((h) => [h, 1])));
    for (const h of ORIGINS.nearHosts.slice(1)) budget.spend(h);
    budget.refuse(ORIGINS.nearHosts[0] as string, 'HTTP 429');
    let signIns = 0;
    const out = await runSmoke(opts({ budget, launch: async () => fakeBrowser('signed-out').context, signIn: async () => (signIns++, { ok: true, address: '0xabc' }) }));
    expect(out.results[0]?.verdict).toMatchObject({ kind: 'not-run-budget', reason: expect.stringContaining('sign-in not started') });
    expect(signIns).toBe(0);
  });
});
