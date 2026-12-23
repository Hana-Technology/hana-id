// The release steps. The COOP check (src/release.ts): the canary in the console's one slot, its verdict by exit code,
// its time limit and Stop (the whole process group ends), the pass noted only for exit 0 on a clean HEAD, the run
// record, and the page. The SDK tag and tarballs (src/sdk-release.ts): each refusal, the push argv, the tarballs and
// SHA256SUMS from a fixture repository, the temporary worktree always removed, the slot, and the page.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type GitRun, type GitWrite, gitWriteIn } from '@hana-id/scripts/lib/deploy-env.ts';
import { SDK_PACKAGES } from '@hana-id/scripts/lib/pack-check.ts';
import { HELD_SDK_VERSIONS, heldSdkVersionProblem, readSdkVersion } from '@hana-id/scripts/lib/sdk-version.ts';
import { writeSecretJson } from '@hana-id/scripts/lib/secrets.ts';
import { gitIn } from '@hana-id/scripts/verify-stamp.mjs';
import { createRecorder } from '@hana-id/scripts/lib/run-record.ts';
import { coopResult, renderDeploy, renderHistory, renderRelease, tieTagPress } from '../public/render.js';
import { repoRoot } from '@hana-id/env';
import { newRunId } from '@hana-id/scripts/lib/run-record.ts';
import { deployController, LOCK_FILE } from '../src/deploy.ts';
import { CANARY_ENV_KEYS, COOP_EXIT, COOP_LIMIT_MS, COOP_PASS_FILE, COOP_PASS_FORMAT, COOP_PASS_MAX_AGE_MS, COOP_RESULT, DEADLINE_SLACK_MS, canaryEnv, cleanLine, coopArgv, coopOutcome, coopPassProblem, coopPassView, spawnCanary } from '../src/release.ts';
import { readRuns, RUNS_READ } from '../src/runs.ts';
import { type SdkDeps, type TarballDeps, type TarballResult, GITHUB_REPO, PROVENANCE_FILE, SUMS_FILE, folderState, isRepoPushUrl, packEnv, pushUrlProblem, sdkTagCode, sdkTagPlan, sdkTagPushArgv, sdkView, sumsText, tarballNames } from '../src/sdk-release.ts';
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

// ---- the SDK tag and the tarballs (src/sdk-release.ts) ----

const DEPLOY_TAG = `${ENV}-2026-12-18`;
const sh = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** The four packages at `version` (or one of them at another). */
function writePackages(work: string, versions: Partial<Record<'core' | 'web' | 'react' | 'sodax', string>> = {}, base = '0.9.0'): void {
  for (const p of SDK_PACKAGES) {
    const short = p.dir.split('/').at(-1) as 'core' | 'web' | 'react' | 'sodax';
    const v = versions[short] ?? base;
    mkdirSync(join(work, p.dir, 'src'), { recursive: true });
    writeFileSync(join(work, p.dir, 'package.json'), `${JSON.stringify({ name: p.name, version: v, private: true }, null, 2)}\n`);
    writeFileSync(join(work, p.dir, p.versionFile), `export const VERSION = '${v}';\n`);
  }
}

interface Fixture {
  dir: string;
  /** The folder holding .secrets/ (outside the checkout, so the checkout stays clean). */
  root: string;
  work: string;
  bare: string;
  commit: string;
  git: GitRun;
  write: GitWrite;
}

/**
 * A checkout with origin (a bare repository): the four packages, pushed as develop, tagged as the env's deploy, a
 * passing full deploy record for it, and a fresh COOP pass for it, unless told otherwise.
 */
function sdkFixture(o: { versions?: Partial<Record<'core' | 'web' | 'react' | 'sodax', string>>; record?: 'pass' | 'fail' | 'none' | 'no-tag'; coop?: 'fresh' | 'none' | 'old' | 'before-tag'; skipVerify?: boolean } = {}): Fixture {
  const dir = tempDir();
  const root = join(dir, 'root');
  const work = join(dir, 'work');
  const bare = join(dir, 'origin.git');
  const hooks = join(dir, 'no-hooks');
  mkdirSync(hooks);
  mkdirSync(join(root, '.secrets', ENV), { recursive: true, mode: 0o700 });
  sh(dir, 'init', '-q', '--bare', '-b', 'develop', bare);
  sh(bare, 'config', 'core.hooksPath', join(bare, 'hooks'));
  sh(dir, 'init', '-q', '-b', 'develop', work);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.hooksPath', hooks], ['tag.gpgSign', 'false'], ['commit.gpgSign', 'false']]) sh(work, 'config', k!, v!);
  writePackages(work, o.versions);
  sh(work, 'add', '-A');
  sh(work, 'commit', '-q', '-m', 'packages');
  sh(work, 'remote', 'add', 'origin', bare);
  sh(work, 'push', '-q', 'origin', 'develop');
  sh(work, 'fetch', '-q', 'origin');
  const commit = sh(work, 'rev-parse', 'HEAD');
  sh(work, 'tag', '-a', DEPLOY_TAG, '-m', `${ENV} deploy`);
  const now = Date.now();
  if ((o.record ?? 'pass') !== 'none') {
    const rec = createRecorder('deploy:all', { root, warn: () => undefined });
    rec.onEvent(o.skipVerify ? { type: 'run-started', command: 'deploy:env', env: ENV, head: commit, flags: ['--skip-verify-check'] } : { type: 'run-started', command: 'deploy:all', env: ENV, head: commit, flags: [] });
    if (o.record !== 'no-tag') rec.onEvent({ type: 'tag', tag: DEPLOY_TAG, pushed: true });
    rec.onEvent({ type: 'run-ended', verdict: o.record === 'fail' ? 'fail' : 'pass', exit: o.record === 'fail' ? 1 : 0 });
  }
  const coop = o.coop ?? 'fresh';
  if (coop !== 'none') {
    const at = coop === 'old' ? now - COOP_PASS_MAX_AGE_MS - 60_000 : coop === 'before-tag' ? now - 3_600_000 : now + 1_000;
    writeSecretJson(join(root, '.secrets', ENV, COOP_PASS_FILE), { format: COOP_PASS_FORMAT, env: ENV, commit, tree: 'c'.repeat(40), passedAt: new Date(Math.min(at, now + 1_000)).toISOString(), run: null });
  }
  return { dir, root, work, bare, commit, git: gitIn(work), write: gitWriteIn(work) };
}

/** The plan's deps for a fixture (origin's push URL is the bare repository there). */
const planDeps = (f: Fixture, over: Partial<SdkDeps> = {}): SdkDeps => ({ git: f.git, write: f.write, secretsRoot: f.root, pushUrls: [f.bare], now: () => Date.now() + 5_000, ...over });
const refusals = (r: ReturnType<typeof sdkTagPlan>): string[] => ('refusals' in r ? r.refusals : []);

// Each test makes a git repository and its origin, about 15 git processes: the 30 s limit of the tests that start programs.
describe('the SDK tag: every check before it', { timeout: 30_000 }, () => {
  it('passes on the deployed develop commit with a fresh COOP pass, the code bound to the tag and commit', () => {
    const f = sdkFixture();
    const r = sdkTagPlan(ENV, planDeps(f));
    expect(refusals(r)).toEqual([]);
    if (!('plan' in r)) throw new Error('no plan');
    expect(r.plan).toMatchObject({ version: '0.9.0', tag: 'sdk-v0.9.0', commit: f.commit, deployTag: DEPLOY_TAG });
    expect(r.plan.code).toMatch(/^sdk-v0\.9\.0-[0-9a-f]{6}$/u);
    expect(r.plan.code).toBe(sdkTagCode({ env: ENV, tag: 'sdk-v0.9.0', commit: f.commit, deployTag: DEPLOY_TAG }));
    expect(sdkTagCode({ env: ENV, tag: 'sdk-v0.9.0', commit: 'f'.repeat(40), deployTag: DEPLOY_TAG })).not.toBe(r.plan.code);
    expect(sdkTagCode({ env: ENV, tag: 'sdk-v0.9.1', commit: f.commit, deployTag: DEPLOY_TAG })).not.toBe(r.plan.code);
  });

  /** What the page is told, on the fixture. */
  const viewOf = (f: Fixture, over: { git?: GitRun } = {}) => sdkView({ env: ENV, git: f.git, secretsRoot: f.root, releasesDir: join(f.dir, 'releases'), now: () => Date.now() + 5_000, ...over });

  it('the page shows the commit the plan takes, the newest deploy tag\'s and never HEAD; none once the tag is here', () => {
    const first = sdkFixture();
    const planned = sdkTagPlan(ENV, planDeps(first));
    expect(viewOf(first).commit).toBe('plan' in planned ? planned.plan.commit : 'no plan');
    // A newer deploy, with its record (the only one: ids of the same second have no order) and COOP pass; then HEAD
    // moves on past it.
    const f = sdkFixture({ record: 'none' });
    sh(f.work, 'commit', '-q', '--allow-empty', '-m', 'later');
    const later = sh(f.work, 'rev-parse', 'HEAD');
    sh(f.work, 'tag', '-a', `${DEPLOY_TAG}b`, '-m', 'later deploy');
    spawnSync('git', ['tag', '-f', '-a', DEPLOY_TAG, '-m', 'older', f.commit], { cwd: f.work, env: { ...process.env, GIT_COMMITTER_DATE: '2026-12-18T00:00:00Z' } });
    expect(viewOf(f).commit).toBeNull();
    const rec = createRecorder('deploy:all', { root: f.root, warn: () => undefined });
    rec.onEvent({ type: 'run-started', command: 'deploy:all', env: ENV, head: later, flags: [] });
    rec.onEvent({ type: 'tag', tag: `${DEPLOY_TAG}b`, pushed: true });
    rec.onEvent({ type: 'run-ended', verdict: 'pass', exit: 0 });
    const passFile = join(f.root, '.secrets', ENV, COOP_PASS_FILE);
    writeSecretJson(passFile, { ...JSON.parse(readFileSync(passFile, 'utf8')), commit: later, passedAt: new Date(Date.now() + 1_000).toISOString() });
    sh(f.work, 'commit', '-q', '--allow-empty', '-m', 'after the deploy');
    expect(sh(f.work, 'rev-parse', 'HEAD')).not.toBe(later);
    expect(viewOf(f).commit).toBe(later);
    sh(f.work, 'tag', '-a', 'sdk-v0.9.0', '-m', 'SDK 0.9.0', later);
    expect(viewOf(f)).toMatchObject({ version: '0.9.0', commit: null });
  });

  it.each([
    ['no COOP pass', { coop: 'none' }],
    ['an expired COOP pass', { coop: 'old' }],
    ['a COOP pass from before the deploy tag', { coop: 'before-tag' }],
    ['a failed deploy', { record: 'fail' }],
    ['no deploy record', { record: 'none' }],
    ['a deploy without its tag', { record: 'no-tag' }],
    ['a deploy with --skip-verify-check', { skipVerify: true }],
  ] as const)('the page shows no commit when the run would refuse: %s', (_name, o) => {
    const f = sdkFixture(o);
    expect('refusals' in sdkTagPlan(ENV, planDeps(f))).toBe(true);
    expect(viewOf(f)).toMatchObject({ version: '0.9.0', commit: null });
  });

  it("the page shows no commit when the SDK tag here can't be read", () => {
    const f = sdkFixture();
    const git: GitRun = (args) => (args.at(-1) === 'refs/tags/sdk-v0.9.0' ? { status: 128, stdout: '' } : f.git(args));
    expect(viewOf(f, { git }).commit).toBeNull();
    expect(viewOf(f).commit).toBe(f.commit);
  });

  it('refuses off the deployed commit: origin/develop moved past the deploy tag', () => {
    const f = sdkFixture();
    writeFileSync(join(f.work, 'later.txt'), 'x');
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'later');
    sh(f.work, 'push', '-q', 'origin', 'develop');
    sh(f.work, 'fetch', '-q', 'origin');
    expect(refusals(sdkTagPlan(ENV, planDeps(f))).join('\n')).toMatch(/^Not on the deployed commit: origin\/develop is [0-9a-f]{7}, sandbox-dev's newest deploy tag sandbox-dev-2026-12-18 is on [0-9a-f]{7}\.$/mu);
  });

  it("refuses when origin/develop here is behind origin's", () => {
    const f = sdkFixture();
    const other = join(f.dir, 'other');
    sh(f.dir, 'clone', '-q', '-b', 'develop', f.bare, other);
    sh(other, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'elsewhere');
    sh(other, 'push', '-q', 'origin', 'develop');
    expect(refusals(sdkTagPlan(ENV, planDeps(f))).join('\n')).toContain("is not origin's develop");
  });

  for (const [record, text] of [
    ['fail', 'did not pass (fail)'],
    ['none', 'has no record'],
    ['no-tag', 'did not check every piece'],
  ] as const) {
    it(`refuses when the env's last deploy record ${text}`, () => {
      const f = sdkFixture({ record });
      expect(refusals(sdkTagPlan(ENV, planDeps(f))).join('\n')).toContain(`Not on the deployed commit: ${ENV}'s last deploy here ${text}`);
    });
  }

  it("refuses when the deploy tag's time can't be read (an empty or garbage creatordate)", () => {
    for (const bad of ['', 'garbage']) {
      const f = sdkFixture();
      const git: GitRun = (args) => {
        const r = f.git(args);
        return args[0] === 'for-each-ref' ? { ...r, stdout: r.stdout.replace(/\x1f\d{4}-\d\d-\d\dT[^\x1f]*\x1f/u, `\x1f${bad}\x1f`) } : r;
      };
      const why = refusals(sdkTagPlan(ENV, planDeps(f, { git }))).join('\n');
      expect(why, JSON.stringify(bad)).toMatch(/^Run the COOP check first: the last pass .* is from before the deploy tag sandbox-dev-2026-12-18\.$/mu);
    }
  });

  it('refuses when the qualifying deploy ran with --skip-verify-check', () => {
    expect(refusals(sdkTagPlan(ENV, planDeps(sdkFixture({ skipVerify: true })))).join('\n')).toContain('ran with --skip-verify-check');
  });

  it('refuses an origin with two push URLs', () => {
    const f = sdkFixture();
    sh(f.work, 'config', '--add', 'remote.origin.pushurl', f.bare);
    sh(f.work, 'config', '--add', 'remote.origin.pushurl', `${f.bare}/`);
    expect(refusals(sdkTagPlan(ENV, planDeps(f, { pushUrls: [f.bare, `${f.bare}/`] }))).join('\n')).toContain('origin has 2 push URLs');
  });

  it('refuses without a COOP pass', () => {
    expect(refusals(sdkTagPlan(ENV, planDeps(sdkFixture({ coop: 'none' }))))).toContain('Run the COOP check first.');
  });

  it.each([
    ['an expired one', 'old', /Run the COOP check first: the last COOP pass .* is over 24 hours old/u],
    ['one from before the deploy tag', 'before-tag', /Run the COOP check first: the last pass .* is from before the deploy tag sandbox-dev-2026-12-18\./u],
  ] as const)('refuses with a COOP pass that no longer counts: %s', (_name, coop, why) => {
    expect(refusals(sdkTagPlan(ENV, planDeps(sdkFixture({ coop })))).join('\n')).toMatch(why);
  });

  it('refuses with a COOP pass for another commit', () => {
    const f = sdkFixture();
    const pass = JSON.parse(readFileSync(join(f.root, '.secrets', ENV, COOP_PASS_FILE), 'utf8'));
    writeSecretJson(join(f.root, '.secrets', ENV, COOP_PASS_FILE), { ...pass, commit: 'd'.repeat(40) });
    expect(refusals(sdkTagPlan(ENV, planDeps(f))).join('\n')).toContain('run the COOP check on this commit');
  });

  it('refuses when the tag exists here, or only on origin', () => {
    const f = sdkFixture();
    sh(f.work, 'tag', 'sdk-v0.9.0');
    expect(refusals(sdkTagPlan(ENV, planDeps(f)))).toContain('`sdk-v0.9.0` exists already.');
    sh(f.work, 'push', '-q', 'origin', 'refs/tags/sdk-v0.9.0:refs/tags/sdk-v0.9.0');
    sh(f.work, 'tag', '-d', 'sdk-v0.9.0');
    expect(refusals(sdkTagPlan(ENV, planDeps(f)))).toContain('`sdk-v0.9.0` exists already (on origin; git fetch origin --tags).');
  });

  it('refuses a held version (HELD_SDK_VERSIONS holds none now), naming why', () => {
    expect(HELD_SDK_VERSIONS).toEqual({});
    const held = sdkFixture({ versions: { core: '0.10.0', web: '0.10.0', react: '0.10.0', sodax: '0.10.0' } });
    expect(refusals(sdkTagPlan(ENV, planDeps(held, { heldVersions: { '0.10.0': 'a test hold' } })))).toEqual(['SDK 0.10.0 is held: a test hold. It is tagged only once its line is removed from HELD_SDK_VERSIONS (scripts/lib/sdk-version.ts).']);
    // With the hold lifted the same commit passes.
    expect(refusals(sdkTagPlan(ENV, planDeps(held)))).toEqual([]);
  });

  it('a hold on a version refuses that one only, naming why; the same commit passes without it', () => {
    const f = sdkFixture();
    expect(refusals(sdkTagPlan(ENV, planDeps(f, { heldVersions: { '0.9.0': 'a test hold' } })))).toEqual(['SDK 0.9.0 is held: a test hold. It is tagged only once its line is removed from HELD_SDK_VERSIONS (scripts/lib/sdk-version.ts).']);
    expect(refusals(sdkTagPlan(ENV, planDeps(f)))).toEqual([]);
  });

  it('heldSdkVersionProblem: exact versions only, own keys only', () => {
    const list = { '0.10.0': 'a test hold' };
    expect(heldSdkVersionProblem('0.10.0', list)).toMatch(/^SDK 0\.10\.0 is held: /u);
    expect(heldSdkVersionProblem('0.10.0')).toBeNull();
    for (const v of ['0.9.0', '0.10.1', '0.10.0-rc.1', '0.10', 'toString', '__proto__', 'constructor']) expect(heldSdkVersionProblem(v, list), v).toBeNull();
  });

  it('refuses a checkout with changes', () => {
    const f = sdkFixture();
    writeFileSync(join(f.work, 'stray.txt'), 'x');
    expect(refusals(sdkTagPlan(ENV, planDeps(f)))).toContain('The checkout has changes. Commit or stash them first.');
  });

  it("refuses mixed versions, and a VERSION constant that isn't its package.json's", () => {
    expect(refusals(sdkTagPlan(ENV, planDeps(sdkFixture({ versions: { react: '0.8.0' } })))).join('\n')).toContain("The four packages' versions differ: @hana-id/core 0.9.0, @hana-id/web 0.9.0, @hana-id/react 0.8.0, @hana-id/sodax 0.9.0.");
    const files: Record<string, string> = {};
    for (const p of SDK_PACKAGES) {
      files[join(p.dir, 'package.json')] = JSON.stringify({ name: p.name, version: '0.9.0' });
      files[join(p.dir, p.versionFile)] = "export const VERSION = '0.9.0';\n";
    }
    expect(readSdkVersion((p) => files[p] ?? null)).toEqual({ version: '0.9.0' });
    expect(readSdkVersion((p) => (p === 'packages/web/src/version.ts' ? "export const VERSION = '0.8.0';\n" : (files[p] ?? null)))).toEqual({ problem: "@hana-id/web's VERSION (0.8.0) is not its package.json's 0.9.0" });
    expect(readSdkVersion((p) => (p.endsWith('package.json') ? JSON.stringify({ ...JSON.parse(files[p]!), version: '1.0.0-rc.1' }) : "export const VERSION = '1.0.0-rc.1';\n"))).toEqual({ problem: '1.0.0-rc.1 is not a release version (x.y.z)' });
  });

  it("refuses an origin that pushes anywhere but the GitHub repository, pushInsteadOf included", () => {
    const f = sdkFixture();
    // The real check (no test URL list): the bare repository is not GitHub.
    expect(refusals(sdkTagPlan(ENV, planDeps(f, { pushUrls: undefined }))).join('\n')).toContain(`not github.com/${GITHUB_REPO}`);
    // origin named as GitHub, but pushes rewritten elsewhere: refused, the password left out.
    sh(f.work, 'remote', 'set-url', 'origin', `https://github.com/${GITHUB_REPO}.git`);
    sh(f.work, 'config', `url.https://user:hunter2@evil.example/x.git.pushInsteadOf`, `https://github.com/${GITHUB_REPO}.git`);
    const why = pushUrlProblem(f.git);
    expect(why).toContain('origin pushes to https://evil.example/x.git');
    expect(why).not.toContain('hunter2');
    sh(f.work, 'config', '--unset', `url.https://user:hunter2@evil.example/x.git.pushInsteadOf`);
    expect(pushUrlProblem(f.git)).toBeNull();
    sh(f.work, 'config', 'remote.origin.pushurl', 'git@gitlab.com:Hana-Technology/hana-id.git');
    expect(pushUrlProblem(f.git)).toContain('git@gitlab.com');
    for (const u of [`https://github.com/${GITHUB_REPO}`, `https://github.com/${GITHUB_REPO}.git`, `git@github.com:${GITHUB_REPO}.git`, `ssh://git@github.com/${GITHUB_REPO}.git`, 'https://github.com/hana-technology/hana-id.git']) expect(isRepoPushUrl(u), u).toBe(true);
    for (const u of ['https://github.com/Hana-Technology/hana-id-fork.git', 'https://github.com.evil.example/Hana-Technology/hana-id.git', 'https://evil.example/github.com/Hana-Technology/hana-id.git', 'http://github.com/Hana-Technology/hana-id.git', 'https://x@github.com/Hana-Technology/hana-id.git', 'file:///tmp/hana-id']) expect(isRepoPushUrl(u), u).toBe(false);
  });

  it('pushes with one fixed argv: an explicit refs/tags refspec, never --force', () => {
    expect(sdkTagPushArgv('sdk-v0.9.0')).toEqual(['push', '--no-follow-tags', 'origin', 'refs/tags/sdk-v0.9.0:refs/tags/sdk-v0.9.0']);
    for (const bad of ['sdk-v0.9.0 --force', '--force', 'sdk-v1.0.0-rc.1', 'v0.9.0', 'sdk-v01.0.0', '+sdk-v0.9.0']) expect(() => sdkTagPushArgv(bad), bad).toThrow(/not an SDK tag/u);
  });
});

/** A controller whose release steps run on the fixture; `write` sees every git write. */
function sdkHarness(f: Fixture, o: { write?: GitWrite; tarballs?: Partial<TarballDeps>; questionMs?: number } = {}) {
  const writes: string[][] = [];
  const write: GitWrite = (args) => {
    writes.push(args);
    return (o.write ?? f.write)(args);
  };
  const c = deployController({
    envs: () => [ENV],
    runningElsewhere: () => false,
    next: () => ({ resume: null, checks: true }),
    recorder: (command) => createRecorder(command, { root: f.root, warn: () => undefined }),
    lockDir: () => join(f.root, '.secrets', ENV),
    echo: () => undefined,
    ...(o.questionMs ? { questionMs: o.questionMs } : {}),
    releaseDeps: { git: f.git, secretsRoot: f.root, sdk: { write, pushUrls: [f.bare], now: () => Date.now() + 5_000, ...o.tarballs } },
  });
  const question = async () => {
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      const r = c.state(ENV).run;
      if (r?.question || r?.done) return r!;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error('no question');
  };
  return { c, writes, question, start: (kind: 'sdk-tag' | 'sdk-tarballs', body: unknown = { env: ENV }) => c.startRelease(kind, body, c.state(ENV).token) };
}

const remoteTag = (f: Fixture, tag: string): string => sh(f.work, 'ls-remote', '--tags', 'origin', `refs/tags/${tag}^{}`).split(/\s/u)[0] ?? '';

describe('the SDK tag in the one slot', () => {
  it('asks with the code, takes the env name or the code, and pushes an annotated tag on the deployed commit', async () => {
    const f = sdkFixture();
    // push.followTags on, and another annotated tag here: only the SDK tag may reach origin.
    sh(f.work, 'config', 'push.followTags', 'true');
    sh(f.work, 'tag', '-a', 'stray-annotated', '-m', 'not for origin');
    const h = sdkHarness(f);
    expect(h.start('sdk-tag')).toMatchObject({ ok: true });
    const r = await h.question();
    expect(r.question).toMatchObject({ env: ENV, push: { tag: 'sdk-v0.9.0', commit: f.commit } });
    expect(r.question!.code).toMatch(/^sdk-v0\.9\.0-[0-9a-f]{6}$/u);
    expect(r.stoppable).toBe(true);
    // A code from another plan is refused; the env name is taken.
    expect(h.c.answer({ id: r.id, question: r.question!.id, code: 'sdk-v0.9.0-000000', answer: ENV }, r.token!)).toMatchObject({ ok: false, status: 409 });
    expect(h.c.answer({ id: r.id, question: r.question!.id, code: r.question!.code, answer: ENV }, r.token!)).toEqual({ ok: true });
    await h.c.idle();
    const done = h.c.state(ENV).run!;
    expect(done).toMatchObject({ kind: 'sdk-tag', done: true, exit: 0, result: { step: 'sdk-tag', outcome: 'pushed', tag: 'sdk-v0.9.0', commit: f.commit } });
    expect(done.lines.at(-1)).toBe(`Pushed sdk-v0.9.0 on ${f.commit.slice(0, 7)}.`);
    expect(sh(f.work, 'cat-file', '-t', 'sdk-v0.9.0')).toBe('tag');
    expect(sh(f.work, 'tag', '-l', '--format=%(contents:subject)', 'sdk-v0.9.0')).toBe('SDK 0.9.0');
    expect(remoteTag(f, 'sdk-v0.9.0')).toBe(f.commit);
    // The writes: reads of origin, the tag, then the push, with the fixed argv; nothing forced.
    const push = h.writes.filter((w) => w[0] === 'push');
    expect(push).toEqual([['push', '--no-follow-tags', 'origin', 'refs/tags/sdk-v0.9.0:refs/tags/sdk-v0.9.0']]);
    expect(sh(f.bare, 'tag', '-l')).toBe('sdk-v0.9.0');
    // origin is read at the push URL that was checked, never by the remote's name.
    const reads = h.writes.filter((w) => w[0] === 'ls-remote');
    expect(reads.length).toBeGreaterThan(0);
    for (const w of reads) expect(w[w[1] === '--tags' ? 2 : 1]).toBe(f.bare);
    expect(h.writes.flat().some((a) => a === '--force' || a === '-f' || a.startsWith('+'))).toBe(false);
    expect(h.writes.find((w) => w[0] === 'tag')!.slice(0, 4)).toEqual(['tag', '-a', 'sdk-v0.9.0', f.commit]);
    // Its record: in the history, never a deploy's latest.
    const runs = readRuns(ENV, { root: f.root, tags: [] });
    expect(runs.latest?.command).toBe('deploy:all');
    expect(runs.history.find((x) => x.run?.command === 'sdk-tag')?.run).toMatchObject({ status: 'pass' });
    // Again: the tag exists now.
    expect(h.start('sdk-tag')).toMatchObject({ ok: true });
    await h.c.idle();
    expect(h.c.state(ENV).run).toMatchObject({ exit: 1, result: { outcome: 'refused', why: '`sdk-v0.9.0` exists already.' } });
  }, 20_000);

  it('a wrong answer, Stop at the question, or a check failing after the answer: nothing tagged or pushed', async () => {
    const f = sdkFixture();
    const h = sdkHarness(f);
    h.start('sdk-tag');
    let r = await h.question();
    h.c.answer({ id: r.id, question: r.question!.id, code: r.question!.code, answer: 'sandbox' }, r.token!);
    await h.c.idle();
    expect(h.c.state(ENV).run).toMatchObject({ exit: 130, result: { outcome: 'stopped' } });

    h.start('sdk-tag');
    r = await h.question();
    expect(h.c.stop({ id: r.id }, r.token!)).toEqual({ ok: true });
    await h.c.idle();
    expect(h.c.state(ENV).run).toMatchObject({ exit: 130, result: { outcome: 'stopped' } });

    h.start('sdk-tag');
    r = await h.question();
    // The COOP pass goes while the question waits.
    rmSync(join(f.root, '.secrets', ENV, COOP_PASS_FILE));
    h.c.answer({ id: r.id, question: r.question!.id, code: r.question!.code, answer: r.question!.code! }, r.token!);
    await h.c.idle();
    expect(h.c.state(ENV).run).toMatchObject({ exit: 1, result: { outcome: 'refused', why: 'Run the COOP check first.' } });
    expect(h.writes.some((w) => w[0] === 'tag' || w[0] === 'push')).toBe(false);
    expect(sh(f.work, 'tag', '-l', 'sdk-v*')).toBe('');
  }, 20_000);

  it("fails loudly when origin doesn't show the tag on the commit after a push git called good", async () => {
    const f = sdkFixture();
    let pushed = false;
    const write: GitWrite = (args) => {
      if (args[0] === 'push') pushed = true;
      // After the push, origin's tag list comes back without the tag.
      if (pushed && args[0] === 'ls-remote' && args[1] === '--tags') return { status: 0, output: '' };
      return f.write(args);
    };
    const h = sdkHarness(f, { write });
    h.start('sdk-tag');
    const r = await h.question();
    h.c.answer({ id: r.id, question: r.question!.id, code: r.question!.code, answer: ENV }, r.token!);
    await h.c.idle();
    const done = h.c.state(ENV).run!;
    expect(done).toMatchObject({ exit: 1, result: { outcome: 'failed', why: 'Pushed, but origin has no sdk-v0.9.0 after the push.' } });
    expect(done.lines.join('\n')).toContain('FAILED: git said the push worked, but origin has no sdk-v0.9.0 after the push.');
    // The read after the push went to the checked URL too.
    expect(h.writes.filter((w) => w[0] === 'ls-remote').at(-1)).toEqual(['ls-remote', '--tags', f.bare]);
  }, 20_000);

  it('a refused push leaves no tag here, so the next try is not blocked', async () => {
    const f = sdkFixture();
    writeFileSync(join(f.bare, 'hooks', 'pre-receive'), '#!/bin/sh\necho "refused by the test" >&2\nexit 1\n', { mode: 0o755 });
    const h = sdkHarness(f);
    h.start('sdk-tag');
    const r = await h.question();
    h.c.answer({ id: r.id, question: r.question!.id, code: r.question!.code, answer: ENV }, r.token!);
    await h.c.idle();
    const done = h.c.state(ENV).run!;
    expect(done).toMatchObject({ exit: 1, result: { outcome: 'failed' } });
    expect(done.lines.join('\n')).toContain('The tag made here is removed.');
    expect(sh(f.work, 'tag', '-l', 'sdk-v*')).toBe('');
    expect(remoteTag(f, 'sdk-v0.9.0')).toBe('');
  }, 20_000);

  it('the body is strictly {env} with the action token, and one run at a time', async () => {
    const f = sdkFixture();
    const h = sdkHarness(f);
    const token = h.c.state(ENV).token;
    for (const kind of ['sdk-tag', 'sdk-tarballs'] as const) {
      for (const body of [{ env: 'sandbox-x' }, {}, null, { env: ENV, tag: 'sdk-v9.9.9' }, { env: ENV, force: true }, { env: ENV, commit: f.commit }]) expect(h.c.startRelease(kind, body, token), `${kind} ${JSON.stringify(body)}`).toMatchObject({ ok: false, status: 400 });
      expect(h.c.startRelease(kind, { env: ENV }, 'guess')).toMatchObject({ ok: false, status: 403 });
      expect(h.c.start({ env: ENV, kind }, token)).toMatchObject({ ok: false, status: 400 });
    }
    expect(h.start('sdk-tag')).toMatchObject({ ok: true });
    await h.question();
    expect(h.start('sdk-tarballs')).toEqual({ ok: false, status: 409, why: `an SDK tag runs already (${ENV})` });
    const r = h.c.state(ENV).run!;
    expect(h.c.start({ env: ENV, kind: 'deploy' }, h.c.state(ENV).token)).toEqual({ ok: false, status: 409, why: `an SDK tag runs already (${ENV})` });
    h.c.stop({ id: r.id }, r.token!);
    await h.c.idle();
  }, 20_000);
});

/** A stand-in for pnpm: `--fail=<step>` fails that step, `--hang=<step>` never ends it; `pack` writes the package's tarball. */
function fakePnpm(dir: string): string {
  const f = join(dir, 'pnpm.mjs');
  writeFileSync(
    f,
    [
      "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      'let a = process.argv.slice(2);',
      "const opt = (k) => (a[0]?.startsWith(`--${k}=`) ? a.shift().slice(k.length + 3) : null);",
      "const fail = opt('fail');",
      "const hang = opt('hang');",
      "const step = a[0] === 'run' ? a[1] : a[0];",
      "const here = new URL('.', import.meta.url).pathname;",
      "const extra = (n) => { try { return readFileSync(join(here, n), 'utf8'); } catch { return ''; } };",
      "console.log(`fake pnpm ${a.join(' ')} NODE_OPTIONS=${process.env.NODE_OPTIONS ?? 'unset'}`);",
      "if (step === fail) { console.error('failed on purpose'); process.exit(1); }",
      "if (step === hang) { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); }",
      "else if (step === 'pack') {",
      "  const dest = a[a.indexOf('--pack-destination') + 1];",
      "  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));",
      "  writeFileSync(join(dest, `${pkg.name.slice(1).replace('/', '-')}-${pkg.version}.tgz`), `tarball of ${pkg.name} ${pkg.version}${extra('salt.txt')}\\n`);",
      "  const squat = extra('squat.txt');",
      "  if (squat) { mkdirSync(squat, { recursive: true }); writeFileSync(join(squat, 'theirs.txt'), 'x'); }",
      '}',
    ].join('\n'),
  );
  return f;
}

/** The fixture with sdk-v0.9.0 made and pushed (as the SDK tag leaves it). */
function taggedFixture(): Fixture {
  const f = sdkFixture();
  sh(f.work, 'tag', '-a', 'sdk-v0.9.0', '-m', 'SDK 0.9.0');
  sh(f.work, 'push', '-q', 'origin', 'refs/tags/sdk-v0.9.0:refs/tags/sdk-v0.9.0');
  return f;
}

const fileInfoOf = (dir: string, name: string) => ({ name, size: statSync(join(dir, name)).size, sha256: createHash('sha256').update(readFileSync(join(dir, name))).digest('hex') });
const worktrees = (f: Fixture): string[] => sh(f.work, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree '));

describe('the SDK tarballs', () => {
  const setup = (o: { pnpmArgs?: string[]; limitsMs?: TarballDeps['limitsMs']; tagged?: boolean } = {}) => {
    const f = o.tagged === false ? sdkFixture() : taggedFixture();
    const releases = join(f.dir, 'releases');
    const tmpRoot = join(f.dir, 'tmp');
    mkdirSync(tmpRoot);
    const pnpm = [process.execPath, fakePnpm(f.dir), ...(o.pnpmArgs ?? [])];
    const h = sdkHarness(f, { tarballs: { pnpm, releasesDir: releases, tmpRoot, graceMs: 200, env: { ...process.env, NODE_OPTIONS: '--require=/nonexistent.js' }, ...(o.limitsMs ? { limitsMs: o.limitsMs } : {}) } });
    return { f, h, folder: join(releases, 'sdk-0.9.0'), tmpRoot };
  };
  const names = tarballNames('0.9.0');

  it('refuses a held version before anything is built, naming why', async () => {
    const f = taggedFixture();
    const releases = join(f.dir, 'releases');
    const h = sdkHarness(f, { tarballs: { pnpm: [process.execPath, fakePnpm(f.dir)], releasesDir: releases, tmpRoot: f.dir, heldVersions: { '0.9.0': 'a test hold' } } });
    expect(h.start('sdk-tarballs')).toMatchObject({ ok: true });
    await h.c.idle();
    expect(h.c.state(ENV).run).toMatchObject({ exit: 1, result: { outcome: 'refused', files: [], why: 'SDK 0.9.0 is held: a test hold. It is tagged only once its line is removed from HELD_SDK_VERSIONS (scripts/lib/sdk-version.ts).' } });
    expect(existsSync(join(releases, 'sdk-0.9.0'))).toBe(false);
    expect(worktrees(f)).toHaveLength(1);
  });

  it('builds the four from the tag in a temporary worktree, writes SHA256SUMS that checks, and removes the worktree', async () => {
    const { f, h, folder, tmpRoot } = setup();
    // The person's checkout is elsewhere: on a branch with a commit of its own.
    sh(f.work, 'switch', '-q', '-c', 'next');
    sh(f.work, 'commit', '-q', '--allow-empty', '-m', 'next only');
    const head = sh(f.work, 'rev-parse', 'HEAD');
    expect(h.start('sdk-tarballs')).toMatchObject({ ok: true });
    await h.c.idle();
    const r = h.c.state(ENV).run!;
    expect(r.result).toMatchObject({ step: 'sdk-tarballs', outcome: 'built', folder, already: false });
    expect(r.exit).toBe(0);
    expect(readdirSync(folder).sort()).toEqual([...names, SUMS_FILE, PROVENANCE_FILE].sort());
    // Its provenance: the tag, its commit and its own object, and the sums; no staging folder left beside it.
    const prov = JSON.parse(readFileSync(join(folder, PROVENANCE_FILE), 'utf8'));
    expect(prov).toMatchObject({ format: 'hana-id/sdk-tarballs/v1', version: '0.9.0', tag: 'sdk-v0.9.0', commit: f.commit, tagObject: sh(f.work, 'rev-parse', 'refs/tags/sdk-v0.9.0') });
    expect(prov.tagObject).not.toBe(f.commit);
    expect(readdirSync(join(f.dir, 'releases'))).toEqual(['sdk-0.9.0']);
    const res = r.result as TarballResult;
    expect(res.files.map((x) => x.name)).toEqual(names);
    for (const x of res.files) expect(x.sha256).toBe(createHash('sha256').update(readFileSync(join(folder, x.name))).digest('hex'));
    expect(readFileSync(join(folder, SUMS_FILE), 'utf8')).toBe(sumsText(res.files));
    expect(readFileSync(join(folder, SUMS_FILE), 'utf8')).toMatch(/^[0-9a-f]{64} {2}hana-id-core-0\.9\.0\.tgz$/mu);
    // shasum's own check, as a partner runs it.
    expect(spawnSync('shasum', ['-a', '256', '-c', SUMS_FILE], { cwd: folder }).status).toBe(0);
    // The steps ran in order, without the console's NODE_OPTIONS.
    const fake = r.lines.filter((l) => l.startsWith('fake pnpm'));
    expect(fake.map((l) => l.split(' NODE_OPTIONS')[0])).toEqual(['fake pnpm install --frozen-lockfile', 'fake pnpm run pack:check', ...Array(4).fill(expect.stringMatching(/^fake pnpm pack --pack-destination /u))]);
    expect(fake.every((l) => l.endsWith('NODE_OPTIONS=unset'))).toBe(true);
    // The temporary worktree is gone, and the person's checkout didn't move.
    expect(readdirSync(tmpRoot)).toEqual([]);
    expect(worktrees(f)).toHaveLength(1);
    expect(sh(f.work, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(f.work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('next');
    // The page's view: the deployed commit's version, and the folder as built from the tag.
    expect(sdkView({ env: ENV, git: f.git, secretsRoot: f.root, releasesDir: join(f.dir, 'releases') })).toMatchObject({ version: '0.9.0', folder, files: res.files, builtFrom: { tag: 'sdk-v0.9.0', commit: f.commit, confirmed: true } });
    // Again: rebuilt from the tag and compared; the same sums leave the folder as it is.
    const before = readFileSync(join(folder, PROVENANCE_FILE), 'utf8');
    h.start('sdk-tarballs');
    await h.c.idle();
    expect(h.c.state(ENV).run!.result).toMatchObject({ outcome: 'built', already: true });
    expect(h.c.state(ENV).run!.lines.filter((l) => l.startsWith('fake pnpm pack'))).toHaveLength(4);
    expect(readFileSync(join(folder, PROVENANCE_FILE), 'utf8')).toBe(before);
    // A rebuild that gives other sums: refused loudly, both shown, the folder unchanged.
    writeFileSync(join(f.dir, 'salt.txt'), ' changed');
    h.start('sdk-tarballs');
    await h.c.idle();
    const diff = h.c.state(ENV).run!;
    expect(diff.result).toMatchObject({ outcome: 'refused', why: expect.stringContaining("gives other sums than the folder's") });
    expect((diff.result as TarballResult).existing).toEqual(res.files);
    expect((diff.result as TarballResult).files[0]!.sha256).not.toBe(res.files[0]!.sha256);
    expect(diff.lines.join('\n')).toContain('REFUSED: A rebuild from sdk-v0.9.0 gives other sums than');
    expect(readFileSync(join(folder, PROVENANCE_FILE), 'utf8')).toBe(before);
    expect(readdirSync(tmpRoot)).toEqual([]);
  }, 30_000);

  it('refuses a folder not built by this console, even one whose files match its SHA256SUMS, and shows none of its sums', async () => {
    const { f, h, folder } = setup();
    mkdirSync(folder, { recursive: true });
    for (const n of names) writeFileSync(join(folder, n), `someone else's ${n}`);
    writeFileSync(join(folder, SUMS_FILE), sumsText(names.map((n) => fileInfoOf(folder, n))));
    expect(spawnSync('shasum', ['-a', '256', '-c', SUMS_FILE], { cwd: folder }).status).toBe(0);
    h.start('sdk-tarballs');
    await h.c.idle();
    const res = h.c.state(ENV).run!.result as TarballResult;
    expect(res).toMatchObject({ outcome: 'refused', files: [] });
    expect(res.why).toContain('A folder exists, not built by this console');
    expect(res.why).toContain('move it away');
    expect(sdkView({ env: ENV, git: f.git, secretsRoot: f.root, releasesDir: join(f.dir, 'releases') }).files).toEqual([]);
    expect(renderRelease({ token: 't', run: { id: 'r', kind: 'sdk-tarballs', done: true, exit: 1, lines: [], result: res }, coopPass: null, sdk: { version: '0.9.0', problem: null, folder, files: [], builtFrom: null } })).not.toContain('class="sum"');
    // Other files beside a provenance, or sums that don't match: refused too.
    writeFileSync(join(folder, PROVENANCE_FILE), '{}');
    writeFileSync(join(folder, 'notes.txt'), 'x');
    expect(folderState(folder, '0.9.0')).toMatchObject({ state: 'other', why: expect.stringContaining('has other files already') });
    rmSync(join(folder, 'notes.txt'));
    writeFileSync(join(folder, SUMS_FILE), sumsText(names.map((n) => ({ name: n, size: 0, sha256: '0'.repeat(64) }))));
    expect(folderState(folder, '0.9.0')).toMatchObject({ state: 'other', why: expect.stringContaining("doesn't match its sum") });
  }, 20_000);

  it('refuses a folder built from the tag before it was moved or made again', async () => {
    const { f, h, folder } = setup();
    h.start('sdk-tarballs');
    await h.c.idle();
    expect(h.c.state(ENV).run!.result).toMatchObject({ outcome: 'built', already: false });
    // The same name, a new tag object (on the same commit), here and on origin.
    sh(f.work, 'tag', '-d', 'sdk-v0.9.0');
    sh(f.work, 'tag', '-a', 'sdk-v0.9.0', '-m', 'SDK 0.9.0 again');
    sh(f.work, 'push', '-q', '--force', 'origin', 'refs/tags/sdk-v0.9.0:refs/tags/sdk-v0.9.0');
    h.start('sdk-tarballs');
    await h.c.idle();
    expect(h.c.state(ENV).run!.result).toMatchObject({ outcome: 'refused', why: expect.stringContaining('The folder was built from sdk-v0.9.0') });
    expect(sdkView({ env: ENV, git: f.git, secretsRoot: f.root, releasesDir: join(f.dir, 'releases') }).files).toEqual([]);
  }, 20_000);

  it('the page says what the folder claims until a rebuild here confirms it', async () => {
    const { f, h, folder } = setup();
    h.start('sdk-tarballs');
    await h.c.idle();
    const view = (releases = join(f.dir, 'releases')) => sdkView({ env: ENV, git: f.git, secretsRoot: f.root, releasesDir: releases });
    expect(view().builtFrom).toMatchObject({ confirmed: true });
    // The same folder copied elsewhere: what it says, unconfirmed.
    const other = join(f.dir, 'elsewhere');
    mkdirSync(other);
    spawnSync('cp', ['-Rp', folder, join(other, 'sdk-0.9.0')]);
    const v = view(other);
    expect(v.builtFrom).toMatchObject({ tag: 'sdk-v0.9.0', commit: f.commit, confirmed: false });
    const html = renderRelease({ token: 't', run: null, coopPass: null, sdk: v });
    expect(html).toContain('Folder says: built from <code>sdk-v0.9.0</code>');
    expect(html).toContain('Not confirmed here yet');
    expect(renderRelease({ token: 't', run: null, coopPass: null, sdk: view() })).toContain('Tarballs built from <code>sdk-v0.9.0</code>');
  }, 20_000);

  it('compares the rebuild with the folder as it is after the build, not before', async () => {
    const { f, h, folder } = setup();
    h.start('sdk-tarballs');
    await h.c.idle();
    // During the rebuild something adds a file to the folder.
    writeFileSync(join(f.dir, 'squat.txt'), folder);
    h.start('sdk-tarballs');
    await h.c.idle();
    expect(h.c.state(ENV).run!.result).toMatchObject({ outcome: 'refused', why: expect.stringContaining('changed while it ran') });
  }, 20_000);

  it('refuses a tag on develop that no deploy tag of the env names, and a develop behind origin', async () => {
    const { f, h } = setup({ tagged: false });
    writeFileSync(join(f.work, 'later.txt'), 'x');
    sh(f.work, 'add', '-A');
    sh(f.work, 'commit', '-q', '-m', 'later');
    sh(f.work, 'push', '-q', 'origin', 'develop');
    sh(f.work, 'fetch', '-q', 'origin');
    sh(f.work, 'tag', '-a', 'sdk-v0.9.0', '-m', 'SDK 0.9.0');
    sh(f.work, 'push', '-q', 'origin', 'refs/tags/sdk-v0.9.0:refs/tags/sdk-v0.9.0');
    h.start('sdk-tarballs');
    await h.c.idle();
    expect(h.c.state(ENV).run!.result).toMatchObject({ outcome: 'refused', why: expect.stringContaining('which no sandbox-dev deploy tag names') });
    // Tagged as deployed, but origin's develop moved on.
    const g = taggedFixture();
    const other = join(g.dir, 'other');
    sh(g.dir, 'clone', '-q', '-b', 'develop', g.bare, other);
    sh(other, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'elsewhere');
    sh(other, 'push', '-q', 'origin', 'develop');
    const h2 = sdkHarness(g, { tarballs: { pnpm: [process.execPath, fakePnpm(g.dir)], releasesDir: join(g.dir, 'releases'), tmpRoot: g.dir } });
    h2.start('sdk-tarballs');
    await h2.c.idle();
    expect(h2.c.state(ENV).run!.result).toMatchObject({ outcome: 'refused', why: expect.stringContaining("is not origin's develop") });
  }, 30_000);

  it('a PROVENANCE.json with malformed entries is refused cleanly, not thrown', () => {
    const dir = join(tempDir(), 'sdk-0.9.0');
    mkdirSync(dir);
    const files = names.map((n) => {
      writeFileSync(join(dir, n), n);
      return fileInfoOf(dir, n);
    });
    writeFileSync(join(dir, SUMS_FILE), sumsText(files));
    for (const bad of [{ files: [null, 1, 'x', {}] }, { files: files.map((x) => ({ ...x, sha256: 5 })) }, { files: files.map((x) => ({ ...x, name: { toString: 1 } })) }, { files: 'nope' }, null, []]) {
      writeFileSync(join(dir, PROVENANCE_FILE), JSON.stringify(bad === null || Array.isArray(bad) ? bad : { format: 'hana-id/sdk-tarballs/v1', version: '0.9.0', tag: 'sdk-v0.9.0', commit: 'a', tagObject: 'b', ...bad }));
      expect(folderState(dir, '0.9.0'), JSON.stringify(bad)).toMatchObject({ state: 'other', why: expect.stringContaining("doesn't name these files and sums") });
    }
  });

  it('refuses a tag on a commit that is not on origin/develop and no deploy tag names', async () => {
    const { f, h } = setup({ tagged: false });
    sh(f.work, 'switch', '-q', '-c', 'next');
    sh(f.work, 'commit', '-q', '--allow-empty', '-m', 'next only');
    sh(f.work, 'tag', '-a', 'sdk-v0.9.0', '-m', 'SDK 0.9.0');
    sh(f.work, 'push', '-q', 'origin', 'refs/tags/sdk-v0.9.0:refs/tags/sdk-v0.9.0');
    h.start('sdk-tarballs');
    await h.c.idle();
    expect(h.c.state(ENV).run!.result).toMatchObject({ outcome: 'refused', why: expect.stringContaining('which is not on origin/develop. Check the tag first.') });
  }, 20_000);

  it('a folder that appears while it builds is left alone: nothing half-filled, no staging folder left', async () => {
    const { f, h, folder } = setup();
    writeFileSync(join(f.dir, 'squat.txt'), folder);
    h.start('sdk-tarballs');
    await h.c.idle();
    expect(h.c.state(ENV).run!.result).toMatchObject({ outcome: 'refused', why: expect.stringContaining('appeared while it ran') });
    expect(readdirSync(folder)).toEqual(['theirs.txt']);
    expect(readdirSync(join(f.dir, 'releases'))).toEqual(['sdk-0.9.0']);
  }, 20_000);

  it('refuses without the tag here, or on origin', async () => {
    const { f, h } = setup({ tagged: false });
    h.start('sdk-tarballs');
    await h.c.idle();
    expect(h.c.state(ENV).run!.result).toMatchObject({ outcome: 'refused', why: 'No `sdk-v0.9.0` here. Tag it first.' });
    sh(f.work, 'tag', '-a', 'sdk-v0.9.0', '-m', 'SDK 0.9.0');
    h.start('sdk-tarballs');
    await h.c.idle();
    expect(h.c.state(ENV).run!.result).toMatchObject({ outcome: 'refused', why: '`sdk-v0.9.0` is not on origin. Push it first.' });
  }, 20_000);

  for (const [what, args, outcome] of [
    ['pack:check fails', ['--fail=pack:check'], 'failed'],
    ['a pack fails', ['--fail=pack'], 'failed'],
    ['a step passes its time limit', ['--hang=install'], 'timeout'],
  ] as const) {
    it(`removes the temporary worktree and writes nothing when ${what}`, async () => {
      const { f, h, folder, tmpRoot } = setup({ pnpmArgs: [...args], limitsMs: { install: 1_000 } });
      h.start('sdk-tarballs');
      await h.c.idle();
      expect(h.c.state(ENV).run!.result).toMatchObject({ outcome, folder });
      expect(h.c.state(ENV).run!.exit).toBe(outcome === 'timeout' ? 124 : 1);
      expect(exists(folder)).toBe(false);
      expect(readdirSync(tmpRoot)).toEqual([]);
      expect(worktrees(f)).toHaveLength(1);
    }, 20_000);
  }

  it('Stop ends the running step, removes the worktree and writes nothing', async () => {
    const { f, h, folder, tmpRoot } = setup({ pnpmArgs: ['--hang=pack:check'] });
    h.start('sdk-tarballs');
    const until = Date.now() + 10_000;
    while (Date.now() < until && !h.c.state(ENV).run!.lines.some((l) => l.includes('fake pnpm run pack:check'))) await new Promise((res) => setTimeout(res, 20));
    const r = h.c.state(ENV).run!;
    expect(h.c.stop({ id: r.id }, r.token!)).toEqual({ ok: true });
    await h.c.idle();
    expect(h.c.state(ENV).run).toMatchObject({ exit: 130, result: { outcome: 'stopped' } });
    expect(exists(folder)).toBe(false);
    expect(readdirSync(tmpRoot)).toEqual([]);
    expect(worktrees(f)).toHaveLength(1);
  }, 20_000);

  it("the steps' environment: what corepack, pnpm and npm need, never NODE_OPTIONS or a token", () => {
    const e = packEnv({ PATH: '/bin', HOME: '/h', NODE_OPTIONS: '--require x', GITHUB_TOKEN: 'ghp_x', CLOUDFLARE_API_TOKEN: 'y', COREPACK_HOME: '/c' });
    expect(e).toEqual({ PATH: '/bin', HOME: '/h', COREPACK_HOME: '/c', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' });
  });
});

describe('the page: the SDK tag and tarballs', () => {
  const state = (over: object = {}) => ({ token: 't', run: null, busy: null, elsewhere: false, next: { resume: null, checks: false }, coopPass: null, sdk: { version: '0.9.0', problem: null, folder: null, files: [] }, ...over });
  const run = (over: object = {}) => ({ id: 'r1', token: 'tk', env: ENV, kind: 'sdk-tag', from: null, startedAt: '2026-12-18T03:00:00Z', lines: [EVIL], question: null, done: true, exit: 0, error: null, recordId: null, stoppable: false, result: null, ...over });
  const file = { name: 'hana-id-core-0.9.0.tgz', size: 123_456, sha256: 'e'.repeat(64) };

  it('offers Tag sdk-v<x> and Build tarballs when idle; off while busy; the tag off when the versions differ', () => {
    const idle = renderRelease(state());
    expect(idle).toMatch(/data-act="sdk-tag">Tag sdk-v0\.9\.0<\/button>/u);
    expect(idle).toMatch(/data-act="tarballs">Build tarballs<\/button>/u);
    expect(renderRelease(state({ busy: ENV }))).toMatch(/data-act="sdk-tag" disabled/u);
    expect(renderRelease(state({ busy: ENV }))).toMatch(/data-act="tarballs" disabled/u);
    const mixed = renderRelease(state({ sdk: { version: null, problem: `The four packages' versions differ: ${EVIL}`, folder: null, files: [] } }));
    expect(mixed).toMatch(/data-act="sdk-tag" disabled>Tag SDK<\/button>/u);
    expect(mixed).toContain('The four packages&#39; versions differ');
    expect(mixed).not.toContain('<img');
  });

  it("the tag's question: the tag, the commit, the code or the env name, Push and Stop", () => {
    const html = renderRelease(state({ busy: ENV, run: run({ done: false, exit: null, stoppable: true, question: { id: 'q1', code: 'sdk-v0.9.0-4be210', env: ENV, push: { tag: 'sdk-v0.9.0', commit: HEADC } } }) }));
    expect(html).toContain('<div class="big">Waiting for you</div><div class="sub">Check the commit, then type the code.</div>');
    expect(html).toContain('jp-badge-warning">Waiting</span>');
    expect(html).not.toContain('Tagging');
    expect(html).toContain('class="jp-alert jp-alert-warning confirm tag-ask"');
    expect(html).toContain(`<p class="commit"><code title="${HEADC}">${HEADC.slice(0, 8)}</code></p>`);
    expect(html).not.toContain('The commit changed');
    expect(html).toContain('Pushes <code>sdk-v0.9.0</code> on this commit. Type <code>sdk-v0.9.0-4be210</code> or <code>sandbox-dev</code> to push.');
    expect(html).toContain('id="confirm-input"');
    expect(html).toContain('data-code="sdk-v0.9.0-4be210"');
    expect(html).toMatch(/data-act="confirm" disabled>Push<\/button>/u);
    expect(html).toContain('data-act="stop-run"');
    expect(html).not.toContain('<img');
    // The Deploy box shows none of it.
    expect(renderDeploy(state({ busy: ENV, run: run({ done: false, question: { id: 'q1', code: 'c', env: ENV, push: { tag: 't', commit: HEADC } } }) }), { env: ENV })).not.toContain('confirm-input');
  });

  it('no question yet: still "Tagging…", no commit to check', () => {
    const html = renderRelease(state({ busy: ENV, run: run({ done: false, exit: null, stoppable: true }) }));
    expect(html).toContain('Tagging…');
    expect(html).not.toContain('Waiting for you');
    expect(html).not.toContain('class="commit"');
  });

  it('the commit to be tagged is under the Tag button before the press; none without a version or once tagged', () => {
    const html = renderRelease(state({ sdk: { version: '0.9.0', commit: HEADC, problem: null, folder: null, files: [] } }));
    const line = `<p class="sub">Tag sdk-v0.9.0 would go on <code title="${HEADC}">${HEADC.slice(0, 8)}</code></p>`;
    expect(html.indexOf(line)).toBeGreaterThan(html.indexOf('data-act="sdk-tag"'));
    expect(renderRelease(state())).not.toContain('would go on <code');
    expect(renderRelease(state({ sdk: { version: null, commit: null, problem: 'x', folder: null, files: [] } }))).not.toContain('would go on <code');
    expect(renderRelease(state({ sdk: { version: '0.9.0', commit: EVIL, problem: null, folder: null, files: [] } }))).not.toContain('<img');
  });

  it("the question shows the commit really tagged, and says so when it isn't the one shown at the press", () => {
    const waiting = state({ busy: ENV, run: run({ done: false, exit: null, stoppable: true, question: { id: 'q1', code: 'c', env: ENV, push: { tag: 'sdk-v0.9.0', commit: HEADC } } }) });
    const old = 'b'.repeat(40);
    const press = tieTagPress({ commit: old, before: null, run: null }, waiting.run);
    const html = renderRelease(waiting, { tagPress: press });
    expect(html).toContain(`<strong>The commit changed.</strong> It was <code title="${old}">${old.slice(0, 8)}</code> when you pressed Tag. Now it is:</p><p class="commit"><code title="${HEADC}">`);
    expect(renderRelease(waiting, { tagPress: { ...press!, commit: EVIL } })).not.toContain('<img');
    for (const tagPress of [null, { ...press!, commit: HEADC }, { ...press!, commit: null }, { ...press!, run: 'another' }]) expect(renderRelease(waiting, { tagPress }), JSON.stringify(tagPress)).not.toContain('The commit changed');
  });

  it('a press is tied to the run it started only', () => {
    const press = { commit: HEADC, before: 'r0', run: null };
    expect(tieTagPress(null, run())).toBeNull();
    expect(tieTagPress(press, null)).toBe(press);
    expect(tieTagPress(press, run({ id: 'r0' }))).toBe(press);
    expect(tieTagPress(press, run({ kind: 'coop-canary' }))).toBe(press);
    const tied = tieTagPress(press, run());
    expect(tied).toEqual({ ...press, run: 'r1' });
    expect(tieTagPress(tied, run({ id: 'r2' }))).toBe(tied);
  });

  it("the results: pushed, refused with why (escaped), the tarballs' folder and sums", () => {
    expect(renderRelease(state({ run: run({ result: { step: 'sdk-tag', outcome: 'pushed', tag: 'sdk-v0.9.0', commit: HEADC, why: null } }) }))).toContain('jp-alert-success">Pushed sdk-v0.9.0 on aaaaaaa.</div>');
    const refused = renderRelease(state({ run: run({ exit: 1, result: { step: 'sdk-tag', outcome: 'refused', tag: null, commit: null, why: `Not on the deployed commit: ${EVIL}` } }) }));
    expect(refused).toContain('jp-alert-danger">Not pushed: Not on the deployed commit: ');
    expect(refused).not.toContain('<img');
    const built = renderRelease(state({ run: run({ kind: 'sdk-tarballs', result: { step: 'sdk-tarballs', outcome: 'built', folder: '/Users/x/Documents/hana-id-releases/sdk-0.9.0', files: [file], already: false, why: null } }) }));
    expect(built).toContain('Built. SHA256SUMS checked.');
    expect(built).toContain('<code>/Users/x/Documents/hana-id-releases/sdk-0.9.0</code>');
    expect(built).toContain(`<code class="sum">${'e'.repeat(64)}</code>`);
    expect(built).toContain('121 KB');
    // Tarballs already in the folder show when idle.
    expect(renderRelease(state({ sdk: { version: '0.9.0', problem: null, folder: '/r/sdk-0.9.0', files: [file], builtFrom: { tag: 'sdk-v0.9.0', commit: HEADC, builtAt: '2026-12-18T03:00:00.000Z', confirmed: true } } }))).toContain('Tarballs built from <code>sdk-v0.9.0</code> (<code>aaaaaaa</code>):');
    expect(renderRelease(state({ sdk: { version: '0.9.0', problem: null, folder: '/r/sdk-0.9.0', files: [file], builtFrom: null } }))).not.toContain('Tarballs built');
    // Sums that differ: both lists.
    const both = renderRelease(state({ run: run({ kind: 'sdk-tarballs', exit: 1, result: { step: 'sdk-tarballs', outcome: 'refused', folder: '/r/sdk-0.9.0', files: [{ ...file, sha256: 'f'.repeat(64) }], existing: [file], already: false, why: 'A rebuild from sdk-v0.9.0 gives other sums than the folder&apos;s.' } }) }));
    expect(both).toContain('In the folder:');
    expect(both).toContain('From the rebuild:');
    expect(both).toContain('e'.repeat(64));
    expect(both).toContain('f'.repeat(64));
    const hist = renderHistory({ history: [{ at: '2026-12-18T03:00:00Z', run: { id: 'x', command: 'sdk-tag', status: 'pass', durationMs: 9_000, failedAt: null, head: HEADC }, tag: null }, { at: '2026-12-18T03:01:00Z', run: { id: 'y', command: 'sdk-tarballs', status: 'pass', durationMs: 90_000, failedAt: null, head: HEADC }, tag: null }], unreadable: 0 });
    expect(hist).toContain('SDK tag');
    expect(hist).toContain('SDK tarballs');
  });
});
