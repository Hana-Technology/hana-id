import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import type { SignInContext } from '../../signin-seam.ts';
import { debugFlagsSet } from '../../run.ts';
import { liveSmokeSecretsDir } from '../../profiles.ts';
import { defaultMailboxPath, makeSignIn, verdictFor } from '../seam.ts';
import { DEBUG_SWITCHES, signInCore } from '../signin.ts';
import type { SignInFailure } from '../types.ts';
import { AUTH, PAGE, SENDER, type World, world } from './fakes.ts';

function seamCtx(w: World, lines: string[], over: Partial<SignInContext> = {}): SignInContext {
  return {
    env: 'sandbox-dev',
    engine: 'chromium',
    origins: { authOrigin: AUTH } as SignInContext['origins'],
    vaultOrigin: 'https://vault.test.example',
    pageOrigin: PAGE,
    contextOptions: Object.freeze({ acceptDownloads: false, serviceWorkers: 'allow' as const, headless: true }),
    budget: w.ctx.budget,
    timeoutMs: 180_000,
    log: (l) => lines.push(l),
    ...over,
  };
}

const run = async (w: World, over: Partial<SignInContext> = {}, sender: string | undefined = SENDER) => {
  const lines: string[] = [];
  const signIn = makeSignIn({ senderOf: () => sender, mailboxPathOf: () => w.ctx.mailboxPath, core: { fetch: w.ctx.fetch!, now: w.ctx.now!, sleep: w.ctx.sleep!, env: {} } });
  return { r: await signIn(w.page as unknown as Page, seamCtx(w, lines, over)), lines };
};

describe('the runner’s seam', () => {
  it('a run from a linked worktree reads the main checkout’s inbox secret, beside the runner’s profiles', async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'lss-worktree-')));
    const [main, linked] = [join(base, 'main'), join(base, 'linked')];
    // No inherited GIT_* (a hook's), so git acts on these folders only.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: base, env, stdio: 'pipe' });
    git('init', '-q', main);
    git('-C', main, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--allow-empty', '-m', 'x');
    git('-C', main, 'worktree', 'add', '-q', '--detach', linked);
    const want = join(main, '.secrets', 'sandbox-dev', 'live-smoke', 'mailbox.json');
    expect(defaultMailboxPath('sandbox-dev', linked)).toBe(want);
    expect(defaultMailboxPath('sandbox-dev', main)).toBe(want);
    expect(defaultMailboxPath('sandbox-dev')).toBe(join(liveSmokeSecretsDir('sandbox-dev'), 'mailbox.json'));
  });

  it('the helper refuses every debug switch the runner refuses, and the same set', async () => {
    expect([...DEBUG_SWITCHES].sort()).toEqual(['DEBUG', 'DEBUG_FILE', 'NODE_DEBUG', 'PWDEBUG']);
    for (const name of DEBUG_SWITCHES) {
      expect(debugFlagsSet({ [name]: '1' })).not.toBeNull();
      const w = await world();
      expect(await signInCore(w.page, { ...w.ctx, env: { [name]: '1' } })).toMatchObject({ failure: 'recording-on' });
    }
  });

  it('signs in and returns the address the page shows; the timing goes to the log', async () => {
    const w = await world();
    const { r, lines } = await run(w);
    expect(r).toEqual({ ok: true, address: w.page.address });
    expect(lines.at(-1)).toBe('sign-in: signed in after 9 s');
  });

  it('signed in but no address on the page is ours', async () => {
    const w = await world();
    w.page.address = 'not an address';
    expect((await run(w)).r).toEqual({ ok: false, verdict: { kind: 'ours', reason: 'sign-in: signed in, but the page shows no EVM address' } });
  });

  it('the sign-in window is checked against the env’s auth origin from the seam’s origins', async () => {
    const w = await world();
    const { r } = await run(w, { origins: { authOrigin: 'https://other-auth.test.example' } as SignInContext['origins'] });
    expect(r).toMatchObject({ ok: false, verdict: { kind: 'ours' } });
    expect(w.popup.fills).toEqual({});
  });

  it('checks the context options itself', async () => {
    const w = await world();
    const { r } = await run(w, { contextOptions: { recordHar: { path: '/tmp/x.har' }, headless: true } });
    expect(r).toMatchObject({ ok: false, verdict: { kind: 'harness', reason: expect.stringContaining('recordHar') } });
    expect(w.calls).toHaveLength(0);
  });

  it('a mail that never comes is the mail service, and the failure line goes to the log', async () => {
    const w = await world(undefined, { delayMs: null });
    const { r, lines } = await run(w);
    expect(r).toEqual({ ok: false, verdict: { kind: 'provider', host: 'api.agentmail.to', cause: 'slow-or-down', reason: 'sign-in failed: provider: mail (no sign-in mail arrived in time)' } });
    expect(lines.at(-1)).toBe('sign-in failed: provider: mail (no sign-in mail arrived in time)');
  });

  it('the runner’s time limit cuts the mail wait, leaving time for the code', async () => {
    const w = await world(undefined, { delayMs: null });
    await run(w, { timeoutMs: 60_000 });
    expect(w.t - Date.parse('2026-12-21T10:00:00.000Z')).toBeLessThanOrEqual(33_000);
  });

  it('a bad env name or a manifest without a sender is the harness, before anything is read', async () => {
    const w = await world();
    expect((await run(w, { env: '../etc' })).r).toMatchObject({ ok: false, verdict: { kind: 'harness' } });
    expect((await run(w, {}, '')).r).toMatchObject({ ok: false, verdict: { kind: 'harness', reason: 'sign-in: the env manifest has no emailIssuer.from' } });
    expect(w.calls).toHaveLength(0);
  });

  it('a log that throws does not end the sign-in', async () => {
    const w = await world();
    const { r } = await run(w, {
      log: () => {
        throw new Error('log down');
      },
    });
    expect(r.ok).toBe(true);
  });

  it.each<[SignInFailure, 'ours' | 'provider', string]>([
    ['secret-file', 'ours', 'harness'],
    ['recording-on', 'ours', 'harness'],
    ['inbox-key', 'ours', 'harness'],
    ['no-code', 'ours', 'harness'],
    ['wrong-origin', 'ours', 'ours'],
    ['page', 'ours', 'ours'],
    ['not-signed-in', 'ours', 'ours'],
    ['inbox-quota', 'provider', 'provider'],
    ['inbox-down', 'provider', 'provider'],
    ['mail-late', 'provider', 'provider'],
    ['budget', 'provider', 'not-run-budget'],
    ['budget', 'ours', 'harness'],
  ])('%s (%s) is the runner’s "%s"', (failure, verdict, kind) => {
    const v = verdictFor({ ok: false, verdict, failure, inboxReads: 0, line: 'sign-in failed: x' });
    expect(v.kind).toBe(kind);
    expect(v.reason).toBe('sign-in failed: x');
    if (failure === 'inbox-quota') expect(v).toMatchObject({ host: 'api.agentmail.to', cause: 'quota' });
  });
});
