// The COOP check (src/release.ts): the canary in the console's one slot, its verdict by exit code, its time limit and
// Stop (the whole process group ends), the pass noted only for exit 0 on a clean HEAD, the run record, and the page.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { createRecorder } from '@hana-id/scripts/lib/run-record.ts';
import { coopResult, renderDeploy, renderHistory, renderRelease } from '../public/render.js';
import { repoRoot } from '@hana-id/env';
import { newRunId } from '@hana-id/scripts/lib/run-record.ts';
import { deployController, LOCK_FILE } from '../src/deploy.ts';
import { CANARY_ENV_KEYS, COOP_EXIT, COOP_LIMIT_MS, COOP_PASS_FILE, COOP_PASS_FORMAT, COOP_PASS_MAX_AGE_MS, COOP_RESULT, DEADLINE_SLACK_MS, canaryEnv, cleanLine, coopArgv, coopOutcome, coopPassProblem, coopPassView, spawnCanary } from '../src/release.ts';
import { readRuns, RUNS_READ } from '../src/runs.ts';
import { tempDir } from './temp.ts';

const ENV = 'sandbox-dev';
const HEADC = 'a'.repeat(40);
const TREE = 'b'.repeat(40);
const EVIL = '<img src=x onerror=alert(1)>"\'&';

/** A fake canary: prints a few lines (a colour code, markup, a secret-looking value), then exits with its argument. */
function fakeCanary(dir: string): string {
  const f = join(dir, 'canary.mjs');
  writeFileSync(
    f,
    [
      "console.log('\\x1b[32mheader check\\x1b[0m: 6 user agents');",
      `console.log(${JSON.stringify(EVIL)});`,
      "console.error('DATABASE_URL=postgres://user:hunter2@db.example/app');",
      'process.stdout.write("no newline at the end");',
      'process.exitCode = Number(process.argv[2]);',
    ].join('\n'),
  );
  return f;
}

/** A canary that never ends: it starts a grandchild, notes both pids, and both ignore SIGTERM (SIGKILL is needed). */
function hangingCanary(dir: string): { file: string; pids: string } {
  const file = join(dir, 'hang.mjs');
  const pids = join(dir, 'pids.txt');
  writeFileSync(
    file,
    [
      "import { spawn } from 'node:child_process';",
      "import { writeFileSync } from 'node:fs';",
      "const g = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)\"], { stdio: 'ignore' });",
      "process.on('SIGTERM', () => {});",
      "writeFileSync(process.argv[2], `${process.pid} ${g.pid}`);",
      "console.log('waiting');",
      'setInterval(() => {}, 1000);',
    ].join('\n'),
  );
  return { file, pids };
}

const gone = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
};
async function waitGone(pid: number, ms = 5_000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (gone(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return gone(pid);
}
async function waitFile(f: string, ms = 5_000): Promise<string> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const t = readFileSync(f, 'utf8');
      if (t.includes(' ')) return t;
    } catch {
      // not yet
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('no pid file');
}

/** A git with a clean checkout at HEADC, or as told. */
function fakeGit(o: { dirty?: boolean | (() => boolean); head?: () => string; tree?: () => string } = {}): GitRun {
  return (args) => {
    if (args[0] === 'rev-parse' && args.at(-1) === 'HEAD') return { status: 0, stdout: `${o.head?.() ?? HEADC}\n` };
    if (args[0] === 'rev-parse' && args.at(-1) === 'HEAD^{tree}') return { status: 0, stdout: `${o.tree?.() ?? TREE}\n` };
    if (args[0] === 'status') return { status: 0, stdout: (typeof o.dirty === 'function' ? o.dirty() : o.dirty) ? ' M envs/sandbox-dev.json\n' : '' };
    return { status: 1, stdout: '' };
  };
}

interface Harness {
  root: string;
  c: ReturnType<typeof deployController>;
  start: (body?: unknown) => ReturnType<ReturnType<typeof deployController>['start']>;
}

function harness(o: { argv?: (env: string) => string[]; git?: GitRun; limitMs?: number; elsewhere?: boolean; pid?: number; root?: string; env?: NodeJS.ProcessEnv; deployAll?: Parameters<typeof deployController>[0]['deployAll'] } = {}): Harness {
  const root = o.root ?? tempDir();
  const dir = join(root, '.secrets', ENV);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const canary = fakeCanary(root);
  const c = deployController({
    envs: () => [ENV],
    runningElsewhere: () => o.elsewhere ?? false,
    next: () => ({ resume: null, checks: true }),
    recorder: (command) => createRecorder(command, { root, warn: () => undefined }),
    lockDir: () => dir,
    echo: () => undefined,
    ...(o.pid ? { pid: o.pid } : {}),
    ...(o.deployAll ? { deployAll: o.deployAll } : {}),
    releaseDeps: { git: o.git ?? fakeGit(), argv: o.argv ?? (() => [process.execPath, canary, '0']), limitMs: o.limitMs ?? 20_000, graceMs: 200, secretsRoot: root, ...(o.env ? { env: o.env } : {}) },
  });
  return { root, c, start: (body = { env: ENV }) => c.startRelease('coop-canary', body, c.state(ENV).token) };
}

const passFile = (root: string) => join(root, '.secrets', ENV, COOP_PASS_FILE);
const exists = (f: string) => {
  try {
    statSync(f);
    return true;
  } catch {
    return false;
  }
};

describe('the COOP check: its command', () => {
  it("is the canary's own script under the scripts package's tsx, as an argv, the env last", () => {
    const argv = coopArgv(ENV);
    expect(argv[0]).toBe(process.execPath);
    expect(argv[1]).toMatch(/tsx[/\\].*cli\.mjs$/u);
    expect(argv[1]!.startsWith(`${repoRoot}/`)).toBe(true);
    expect(argv.slice(2)).toEqual(['coop-canary.ts', ENV]);
    // A tsx found outside this checkout is refused.
    expect(() => coopArgv(ENV, () => '/tmp/evil/node_modules/tsx/dist/cli.mjs')).toThrow(/outside this checkout/u);
    expect(() => coopArgv(ENV, () => `${repoRoot}-other/node_modules/tsx/dist/cli.mjs`)).toThrow(/outside this checkout/u);
  });

  it('gets a minimal environment with its own deadline: never NODE_OPTIONS or the console\'s other variables', async () => {
    const base = { PATH: '/usr/bin:/bin', HOME: '/Users/x', TMPDIR: '/tmp/x', LANG: 'en_US.UTF-8', PLAYWRIGHT_BROWSERS_PATH: '/pw', NODE_OPTIONS: '--require /tmp/evil.js', CLOUDFLARE_API_TOKEN: 'cf-secret', DATABASE_URL: 'postgres://u:p@h/db', GH_TOKEN: 'gh' };
    const e = canaryEnv(base, 330_000);
    expect(e).toEqual({ PATH: '/usr/bin:/bin', HOME: '/Users/x', TMPDIR: '/tmp/x', LANG: 'en_US.UTF-8', PLAYWRIGHT_BROWSERS_PATH: '/pw', HANA_COOP_DEADLINE_MS: '330000' });
    expect(CANARY_ENV_KEYS).not.toContain('NODE_OPTIONS');
    // The canary started by the console sees exactly that (its deadline a little past the console's limit).
    const d = tempDir();
    const dump = join(d, 'env.mjs');
    // Keys on one line, the values the test reads on another (a line is cut at 400 characters).
    writeFileSync(dump, "const e = process.env; console.log(JSON.stringify(Object.keys(e))); console.log(JSON.stringify({ HOME: e.HOME, PLAYWRIGHT_BROWSERS_PATH: e.PLAYWRIGHT_BROWSERS_PATH, HANA_COOP_DEADLINE_MS: e.HANA_COOP_DEADLINE_MS }));");
    const h = harness({ argv: () => [process.execPath, dump], env: { ...base, PATH: process.env.PATH }, limitMs: 20_000 });
    h.start();
    await h.c.idle();
    const keys: string[] = JSON.parse(h.c.state(ENV).run!.lines.find((l) => l.startsWith('['))!);
    const seen = JSON.parse(h.c.state(ENV).run!.lines.find((l) => l.startsWith('{'))!);
    for (const k of ['NODE_OPTIONS', 'CLOUDFLARE_API_TOKEN', 'DATABASE_URL', 'GH_TOKEN']) expect(keys, k).not.toContain(k);
    expect(seen).toEqual({ HOME: '/Users/x', PLAYWRIGHT_BROWSERS_PATH: '/pw', HANA_COOP_DEADLINE_MS: String(20_000 + DEADLINE_SLACK_MS) });
    expect(keys.every((k) => (CANARY_ENV_KEYS as readonly string[]).includes(k) || k === 'HANA_COOP_DEADLINE_MS' || k.startsWith('__CF')), keys.join(',')).toBe(true);
    expect(canaryEnv({}, COOP_LIMIT_MS + DEADLINE_SLACK_MS)).toEqual({ HANA_COOP_DEADLINE_MS: '330000' });
  });

  it('maps exit codes to outcomes: only 0 passes', () => {
    const r = (code: number | null, over = {}) => coopOutcome({ code, timedOut: false, stopped: false, ...over });
    expect([r(0), r(1), r(2), r(3), r(null), r(0, { timedOut: true }), r(0, { stopped: true })]).toEqual(['pass', 'finding', 'inconclusive', 'failed', 'failed', 'timeout', 'stopped']);
    expect(COOP_EXIT).toEqual({ pass: 0, finding: 1, inconclusive: 2, failed: 3, timeout: 124, stopped: 130 });
    // The page's lines are the server's.
    for (const [k, code] of Object.entries(COOP_EXIT)) expect(coopResult(code), k).toBe(COOP_RESULT[k as keyof typeof COOP_EXIT]);
  });

  it('cleans terminal control characters out of a line', () => {
    expect(cleanLine('\x1b[32mok\x1b[0m\ta\x07b\x1b]0;x')).toBe('ok\tab0;x');
  });
});

describe('the COOP check in the one slot', () => {
  for (const [code, outcome, verdict] of [
    [0, 'pass', 'pass'],
    [1, 'finding', 'fail'],
    [2, 'inconclusive', 'fail'],
  ] as const) {
    it(`exit ${code}: ${outcome}, shown and recorded as such`, async () => {
      const root0 = tempDir();
      const canary = fakeCanary(root0);
      const h = harness({ argv: () => [process.execPath, canary, String(code)] });
      expect(h.start()).toMatchObject({ ok: true });
      await h.c.idle();
      const r = h.c.state(ENV).run!;
      expect(r).toMatchObject({ kind: 'coop-canary', done: true, exit: code, stoppable: false, token: null, result: { outcome, noted: code === 0 ? HEADC : null } });
      expect(r.lines.at(-1)).toContain(COOP_RESULT[outcome]);
      // The output, cleaned and redacted (the page escapes it).
      expect(r.lines).toContain('header check: 6 user agents');
      expect(r.lines).toContain(EVIL);
      expect(r.lines).toContain('no newline at the end');
      expect(r.lines.join('\n')).not.toContain('hunter2');
      expect(r.lines.join('\n')).not.toContain('\x1b');
      // The run record: in the history, never a deploy's latest.
      const runs = readRuns(ENV, { root: h.root, tags: [] });
      expect(runs.latest).toBeNull();
      expect(runs.history).toHaveLength(1);
      expect(runs.history[0]!.run).toMatchObject({ command: 'coop-canary', status: verdict, head: HEADC });
      const log = readFileSync(join(h.root, '.secrets', ENV, 'runs', r.recordId!, 'run.log'), 'utf8');
      expect(log).toContain(EVIL);
      expect(log).not.toContain('hunter2');
      // The pass is noted only on 0.
      expect(exists(passFile(h.root))).toBe(code === 0);
      // The lock is gone after the run.
      expect(exists(join(h.root, '.secrets', ENV, LOCK_FILE))).toBe(false);
    });
  }

  it('the pass file: 0600, names the env, commit, tree and run; P4b can require it for a commit', async () => {
    const h = harness();
    h.start();
    await h.c.idle();
    const f = passFile(h.root);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    const v = JSON.parse(readFileSync(f, 'utf8'));
    expect(v).toMatchObject({ format: COOP_PASS_FORMAT, env: ENV, commit: HEADC, tree: TREE, run: h.c.state(ENV).run!.recordId });
    expect(Date.parse(v.passedAt)).toBeGreaterThan(0);
    expect(coopPassView(ENV, h.root)).toEqual({ commit: HEADC, passedAt: v.passedAt, expired: false, maxAgeMs: COOP_PASS_MAX_AGE_MS });
    expect(coopPassProblem(v, { env: ENV, commit: HEADC })).toBeNull();
    // At most 24 hours old, and never from the future.
    const at = Date.parse(v.passedAt);
    expect(COOP_PASS_MAX_AGE_MS).toBe(86_400_000);
    expect(coopPassProblem(v, { env: ENV, commit: HEADC, now: at + COOP_PASS_MAX_AGE_MS })).toBeNull();
    expect(coopPassProblem(v, { env: ENV, commit: HEADC, now: at + COOP_PASS_MAX_AGE_MS + 1 })).toMatch(/over 24 hours old/u);
    expect(coopPassProblem(v, { env: ENV, commit: HEADC, now: at - 1 })).toMatch(/in the future/u);
    expect(coopPassView(ENV, h.root, at + COOP_PASS_MAX_AGE_MS + 1)).toMatchObject({ expired: true });
    expect(coopPassView(ENV, h.root, at - 1)).toMatchObject({ expired: true });
    for (const bad of [{ ...v, tree: 'x' }, { ...v, tree: 'b'.repeat(39) }, { ...v, passedAt: 'yesterday' }, { ...v, passedAt: '2026-13-40T00:00:00.000Z' }, { ...v, passedAt: '2026-12-18' }]) expect(coopPassProblem(bad, { env: ENV, commit: HEADC }), JSON.stringify(bad)).toMatch(/not one this version writes/u);
    expect(coopPassProblem(v, { env: ENV, commit: 'c'.repeat(40) })).toMatch(/was on aaaaaaaaaaaa, not cccccccccccc/u);
    expect(coopPassProblem(undefined, { env: ENV, commit: HEADC })).toBe('Run the COOP check first.');
    expect(coopPassProblem({ ...v, env: 'sandbox-x' }, { env: ENV, commit: HEADC })).toMatch(/for sandbox-x/u);
    expect(coopPassProblem({ ...v, format: 'x' }, { env: ENV, commit: HEADC })).toMatch(/not one this version writes/u);
  });

  it('a pass on a checkout with changes, or with HEAD moving while it ran, is not noted', async () => {
    const dirty = harness({ git: fakeGit({ dirty: true }) });
    dirty.start();
    await dirty.c.idle();
    expect(dirty.c.state(ENV).run).toMatchObject({ exit: 0 });
    expect(dirty.c.state(ENV).run!.lines.at(-1)).toMatch(/^COOP check passed\. Not noted: the checkout has changes/u);
    expect(dirty.c.state(ENV).run!.result).toEqual({ outcome: 'pass', noted: null, notNoted: 'dirty', cleared: false });
    expect(exists(passFile(dirty.root))).toBe(false);

    let n = 0;
    const late = harness({ git: fakeGit({ dirty: () => n++ > 0 }) });
    late.start();
    await late.c.idle();
    expect(exists(passFile(late.root))).toBe(false);

    let reads = 0;
    const moved = harness({ git: fakeGit({ head: () => (reads++ === 0 ? HEADC : 'd'.repeat(40)) }) });
    moved.start();
    await moved.c.idle();
    expect(moved.c.state(ENV).run!.lines.at(-1)).toMatch(/HEAD moved while it ran/u);
    expect(exists(passFile(moved.root))).toBe(false);

    // Only the tree changes (HEAD the same): not noted either.
    let trees = 0;
    const tree = harness({ git: fakeGit({ tree: () => (trees++ === 0 ? TREE : 'e'.repeat(40)) }) });
    tree.start();
    await tree.c.idle();
    expect(tree.c.state(ENV).run!.result).toMatchObject({ outcome: 'pass', notNoted: 'moved' });
    expect(exists(passFile(tree.root))).toBe(false);
  });

  it('a pass followed by any result but a noted pass on the same commit leaves no pass; Stop keeps it', async () => {
    const root = tempDir();
    const canary = fakeCanary(root);
    const run = async (code: string, git?: GitRun) => {
      const h = harness({ root, argv: () => [process.execPath, canary, code], ...(git ? { git } : {}) });
      h.start();
      await h.c.idle();
      return h.c.state(ENV).run!;
    };
    for (const [code, git, outcome] of [
      ['1', undefined, 'finding'],
      ['2', undefined, 'inconclusive'],
      ['7', undefined, 'failed'],
      ['0', fakeGit({ dirty: true }), 'pass'],
    ] as const) {
      await run('0');
      expect(coopPassProblem(JSON.parse(readFileSync(passFile(root), 'utf8')), { env: ENV, commit: HEADC })).toBeNull();
      const r = await run(code, git);
      expect(r.result, code).toMatchObject({ outcome, cleared: true });
      expect(r.lines.at(-1)).toMatch(/The earlier pass is removed\.$/u);
      expect(exists(passFile(root)), code).toBe(false);
      expect(coopPassView(ENV, root)).toBeNull();
    }
    // The time limit clears it too.
    await run('0');
    const hang = hangingCanary(tempDir());
    const t = harness({ root, argv: () => [process.execPath, hang.file, hang.pids], limitMs: 800 });
    t.start();
    await t.c.idle();
    expect(t.c.state(ENV).run!.result).toMatchObject({ outcome: 'timeout', cleared: true });
    expect(exists(passFile(root))).toBe(false);
    // Stop says nothing about Google: the pass stays.
    await run('0');
    const hang2 = hangingCanary(tempDir());
    const s = harness({ root, argv: () => [process.execPath, hang2.file, hang2.pids] });
    s.start();
    await waitFile(hang2.pids);
    const sr = s.c.state(ENV).run!;
    s.c.stop({ id: sr.id }, sr.token!);
    await s.c.idle();
    expect(s.c.state(ENV).run!.result).toMatchObject({ outcome: 'stopped', cleared: false });
    expect(exists(passFile(root))).toBe(true);
  }, 30_000);

  it('a canary that does not start is a run that failed, not a pass', async () => {
    const h = harness({ argv: () => [join(tempDir(), 'no-such-program')] });
    h.start();
    await h.c.idle();
    expect(h.c.state(ENV).run).toMatchObject({ exit: COOP_EXIT.failed });
    expect(h.c.state(ENV).run!.lines.at(-1)).toMatch(/^COOP check didn't run\./u);
    expect(exists(passFile(h.root))).toBe(false);
  });

  it('the time limit ends the whole process group: SIGTERM, then SIGKILL, grandchild included', async () => {
    const d = tempDir();
    const hang = hangingCanary(d);
    const h = harness({ argv: () => [process.execPath, hang.file, hang.pids], limitMs: 1_000 });
    expect(h.start()).toMatchObject({ ok: true });
    const [child, grandchild] = (await waitFile(hang.pids)).split(' ').map(Number) as [number, number];
    expect(gone(grandchild)).toBe(false);
    await h.c.idle();
    expect(h.c.state(ENV).run).toMatchObject({ exit: COOP_EXIT.timeout });
    expect(h.c.state(ENV).run!.lines.at(-1)).toBe(COOP_RESULT.timeout);
    expect(await waitGone(child)).toBe(true);
    expect(await waitGone(grandchild)).toBe(true);
    expect(exists(passFile(h.root))).toBe(false);
    expect(readRuns(ENV, { root: h.root, tags: [] }).history[0]!.run).toMatchObject({ status: 'fail' });
  }, 15_000);

  it('Stop ends the canary and its grandchild at any time, with its run token only', async () => {
    const d = tempDir();
    const hang = hangingCanary(d);
    const h = harness({ argv: () => [process.execPath, hang.file, hang.pids] });
    const s = h.start();
    const [child, grandchild] = (await waitFile(hang.pids)).split(' ').map(Number) as [number, number];
    const run = h.c.state(ENV).run!;
    expect(run.stoppable).toBe(true);
    expect(h.c.stop({ id: run.id }, 'not-the-token')).toMatchObject({ ok: false, status: 403 });
    expect(h.c.stop({ id: run.id }, run.token!)).toEqual({ ok: true });
    expect(h.c.state(ENV).run!.stoppable).toBe(false);
    await h.c.idle();
    expect(s).toMatchObject({ ok: true });
    expect(h.c.state(ENV).run).toMatchObject({ exit: COOP_EXIT.stopped });
    expect(await waitGone(child)).toBe(true);
    expect(await waitGone(grandchild)).toBe(true);
    expect(readRuns(ENV, { root: h.root, tags: [] }).history[0]!.run).toMatchObject({ status: 'stopped' });
  }, 15_000);

  it('the console stopping (Ctrl-C) ends the canary too', async () => {
    const hang = hangingCanary(tempDir());
    const h = harness({ argv: () => [process.execPath, hang.file, hang.pids] });
    h.start();
    const [, grandchild] = (await waitFile(hang.pids)).split(' ').map(Number) as [number, number];
    h.c.interrupt();
    await h.c.idle();
    expect(h.c.state(ENV).run).toMatchObject({ exit: COOP_EXIT.stopped });
    expect(await waitGone(grandchild)).toBe(true);
  }, 15_000);
});

describe('the COOP check: the one-slot rule and its start', () => {
  it('one run at a time: no COOP check while a deploy runs, and no deploy while a COOP check runs', async () => {
    let finish!: () => void;
    const h = harness({ deployAll: () => new Promise<number>((r) => (finish = () => r(0))) });
    expect(h.c.start({ env: ENV, kind: 'deploy' }, h.c.state(ENV).token)).toMatchObject({ ok: true });
    expect(h.start()).toEqual({ ok: false, status: 409, why: `a deploy runs already (${ENV})` });
    finish();
    await h.c.idle();

    const hang = hangingCanary(tempDir());
    const g = harness({ argv: () => [process.execPath, hang.file, hang.pids] });
    expect(g.start()).toMatchObject({ ok: true });
    expect(g.start()).toEqual({ ok: false, status: 409, why: `a COOP check runs already (${ENV})` });
    expect(g.c.start({ env: ENV, kind: 'deploy' }, g.c.state(ENV).token)).toEqual({ ok: false, status: 409, why: `a COOP check runs already (${ENV})` });
    const run = g.c.state(ENV).run!;
    g.c.stop({ id: run.id }, run.token!);
    await g.c.idle();
  }, 15_000);

  it('refused while a deploy runs in a terminal, or another console holds the lock', () => {
    expect(harness({ elsewhere: true }).start()).toEqual({ ok: false, status: 409, why: 'a deploy runs in a terminal now' });
    const h = harness({ pid: 999_999 });
    writeFileSync(join(h.root, '.secrets', ENV, LOCK_FILE), `${process.pid} othernonce1\n`, { mode: 0o600 });
    expect(h.start()).toMatchObject({ ok: false, status: 409 });
    expect(h.c.state(ENV).run).toBeNull();
  });

  it('the body is strictly {env}, the env from the list, with the action token; a used token is stale', async () => {
    const h = harness();
    const token = h.c.state(ENV).token;
    for (const [body, status] of [
      [{ env: 'sandbox-x' }, 400],
      [{ env: '../x' }, 400],
      [{}, 400],
      [null, 400],
      [[ENV], 400],
      [{ env: ENV, flags: ['--headers-only'] }, 400],
      [{ env: ENV, kind: 'deploy' }, 400],
    ] as const) expect(h.c.startRelease('coop-canary', body, token), JSON.stringify(body)).toMatchObject({ ok: false, status });
    expect(h.c.startRelease('coop-canary', { env: ENV }, undefined)).toMatchObject({ ok: false, status: 403 });
    expect(h.c.startRelease('coop-canary', { env: ENV }, 'guess')).toMatchObject({ ok: false, status: 403 });
    expect(h.c.startRelease('other' as never, { env: ENV }, token)).toMatchObject({ ok: false, status: 400 });
    // The deploy's start doesn't take the COOP check's kind.
    expect(h.c.start({ env: ENV, kind: 'coop-canary' }, token)).toMatchObject({ ok: false, status: 400 });
    expect(h.c.state(ENV).run).toBeNull();
    expect(h.c.startRelease('coop-canary', { env: ENV }, token)).toMatchObject({ ok: true });
    await h.c.idle();
    expect(h.c.startRelease('coop-canary', { env: ENV }, token)).toMatchObject({ ok: false, status: 403 });
  });
});

describe('spawnCanary', () => {
  it('closes stdin and runs without a shell', async () => {
    const d = tempDir();
    const f = join(d, 'stdin.mjs');
    writeFileSync(f, "process.stdin.on('data', () => {}); process.stdin.on('end', () => { console.log('stdin closed'); });");
    const lines: string[] = [];
    const r = await spawnCanary([process.execPath, f], { log: (l) => lines.push(l), onAbort: () => undefined, limitMs: 5_000 });
    expect(r).toMatchObject({ code: 0, timedOut: false, stopped: false });
    expect(lines).toEqual(['stdin closed']);
    // An argument with shell syntax is one argument.
    const echo = join(d, 'argv.mjs');
    writeFileSync(echo, 'console.log(JSON.stringify(process.argv.slice(2)));');
    const got: string[] = [];
    await spawnCanary([process.execPath, echo, '$(touch x); `y`'], { log: (l) => got.push(l), onAbort: () => undefined, cwd: d });
    expect(JSON.parse(got[0]!)).toEqual(['$(touch x); `y`']);
    expect(exists(join(d, 'x'))).toBe(false);
  });
});

describe('the page: the Release box', () => {
  const run = (over: object = {}) => ({ id: 'r1', token: null, env: ENV, kind: 'coop-canary', from: null, startedAt: '2026-12-18T03:00:00Z', lines: ['header check', EVIL], question: null, done: true, exit: 0, error: null, recordId: null, stoppable: false, ...over });
  const state = (over: object = {}) => ({ token: 't', run: null, busy: null, elsewhere: false, next: { resume: null, checks: false }, coopPass: null, ...over });
  const noInjection = (html: string) => {
    expect(html).not.toContain('<img');
    expect(html).not.toContain(EVIL);
  };

  it('offers COOP check when idle; off while the console or a terminal is busy, or a request is out', () => {
    const idle = renderRelease(state());
    expect(idle).toContain('data-act="coop"');
    expect(idle).toMatch(/>COOP check<\/button>/u);
    expect(idle).not.toMatch(/data-act="coop" disabled/u);
    expect(idle).toContain('No COOP pass yet.');
    expect(renderRelease(state({ busy: ENV }))).toMatch(/data-act="coop" disabled/u);
    expect(renderRelease(state({ elsewhere: true }))).toMatch(/data-act="coop" disabled/u);
    expect(renderRelease(state(), { sending: true })).toMatch(/data-act="coop" disabled/u);
  });

  it('while it runs: progress, Stop (when offered) and the output, escaped', () => {
    const html = renderRelease(state({ busy: ENV, run: run({ done: false, exit: null, token: 'tk', stoppable: true }) }));
    expect(html).toContain('COOP check…');
    expect(html).toContain('data-act="stop-run"');
    expect(html).not.toContain('data-act="coop"');
    noInjection(html);
    expect(renderRelease(state({ busy: ENV, run: run({ done: false, exit: null, stoppable: false }) }))).not.toContain('data-act="stop-run"');
  });

  it('the result by exit code: 0 passed, 1 a finding, 2 inconclusive, then the time limit and Stop', () => {
    for (const [exit, text, kind] of [
      [0, 'COOP check passed.', 'success'],
      [1, "COOP check found a problem. Don&#39;t release.", 'danger'],
      [2, "COOP check couldn&#39;t finish. Run it again.", 'warning'],
      [124, 'COOP check took over 5 minutes: stopped.', 'warning'],
      [130, 'COOP check stopped.', 'warning'],
      [3, 'COOP check didn&#39;t run.', 'warning'],
    ] as const) {
      const html = renderRelease(state({ run: run({ exit }) }));
      expect(html, String(exit)).toContain(`jp-alert-${kind}">${text}`);
      noInjection(html);
    }
    // From the run's structured result, never from its output lines.
    const noted = renderRelease(state({ run: run({ lines: ['COOP check passed. fake'], result: { outcome: 'pass', noted: HEADC, notNoted: null, cleared: false } }) }));
    expect(noted).toContain('jp-alert-success">COOP check passed. Noted for aaaaaaaaaaaa.</div>');
    expect(noted).not.toContain('fake</div>');
    expect(renderRelease(state({ run: run({ result: { outcome: 'pass', noted: null, notNoted: 'dirty', cleared: true } }) }))).toContain('COOP check passed. Not noted: the checkout has changes. Commit or stash, then run it again. The earlier pass is removed.');
    expect(renderRelease(state({ run: run({ exit: 1, lines: [`COOP check passed. ${EVIL}`], result: { outcome: 'finding', noted: null, notNoted: null, cleared: true } }) }))).toContain("jp-alert-danger\">COOP check found a problem. Don&#39;t release. The earlier pass is removed.");
  });

  it('the last pass noted: its commit, time and age; "expired" past 24 h or from the future', () => {
    const at = Date.parse('2026-12-18T03:02:00.000Z');
    const pass = (over = {}) => state({ coopPass: { commit: HEADC, passedAt: '2026-12-18T03:02:00.000Z', expired: false, maxAgeMs: 86_400_000, ...over } });
    const html = renderRelease(pass(), { now: at + 3 * 3_600_000 });
    expect(html).toMatch(/Last pass: <code title="a{40}">a{8}<\/code>/u);
    expect(html).toContain('3 h ago');
    expect(html).not.toContain('expired');
    expect(renderRelease(pass(), { now: at + 86_400_001 })).toContain('expired');
    expect(renderRelease(pass(), { now: at - 1 })).toContain('expired');
    expect(renderRelease(pass({ expired: true }), { now: at + 1 })).toContain('expired');
  });

  it('the Deploy box leaves the COOP check to the Release box, and History names it', () => {
    const d = renderDeploy(state({ busy: ENV, run: run({ done: false, exit: null }) }), { env: ENV });
    expect(d).not.toContain('COOP check');
    expect(d).not.toContain('header check');
    expect(d).toMatch(/data-act="start" data-kind="deploy" disabled/u);
    const done = renderDeploy(state({ run: run() }), { env: ENV });
    expect(done).not.toContain('Finished.');
    const hist = renderHistory({ history: [{ at: '2026-12-18T03:00:00Z', run: { id: 'x', command: 'coop-canary', status: 'pass', durationMs: 90_000, failedAt: null, head: HEADC }, tag: null }], unreadable: 0 });
    expect(hist).toContain('COOP check');
  });
});

describe('the history reads every kept run', () => {
  it('a deploy stays the latest behind 100 newer COOP checks (RUNS_READ covers every group)', () => {
    const root = tempDir();
    const dir = join(root, '.secrets', ENV, 'runs');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const write = (command: 'deploy:all' | 'coop-canary', ms: number, i: number) => {
      const at = new Date(ms).toISOString();
      const id = newRunId(command, ms, () => i.toString(16).padStart(6, '0'));
      const lines = [{ type: 'run-started', command, env: ENV, head: HEADC, flags: [], at, pid: 1 }, { type: 'run-ended', verdict: 'pass', exit: 0, at }];
      writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', { mode: 0o600 });
    };
    const t0 = Date.UTC(2026, 11, 18, 1);
    write('deploy:all', t0, 1);
    for (let i = 0; i < 100; i++) write('coop-canary', t0 + (i + 1) * 60_000, i + 2);
    expect(RUNS_READ).toBe(124);
    const runs = readRuns(ENV, { root, tags: [], alive: () => false });
    expect(runs.latest).toMatchObject({ command: 'deploy:all', status: 'pass' });
    expect(runs.unreadable).toBe(0);
  });
});
