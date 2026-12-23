// The machine-wide lock around `pnpm verify` (scripts/verify-lock.mjs; D413's dated line of 2026-12-07): one run at a
// time across the worktrees of a clone, first come first served; a dead or stale holder taken over; the skip switch;
// the longest wait; release at exit and on a signal. On an injected clock and liveness check (no real sleeps), in
// temporary directories and git repositories; the signal and exit-code cases in child processes.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { withoutGitRepoEnv } from './git-env.ts';
import {
  DEFAULT_STALE_MIN,
  DEFAULT_WAIT_MIN,
  LOCK_FOLDER,
  WAIT_EXIT_CODE,
  acquireLock,
  lockDir,
  lockLimits,
  pidAlive,
  skipRequested,
  type AcquireOptions,
  type Acquired,
  type GaveUp,
} from '../verify-lock.mjs';
import { testTempDir } from './temp.ts';

interface VerifyModule {
  parseArgs(argv: string[]): { lock: boolean; mode: string; plan: boolean };
  takeLock(
    o: { lock: boolean; mode: string },
    deps?: { env?: Record<string, string | undefined>; root?: string; log?: (line: string) => void; lockOptions?: Partial<AcquireOptions> },
  ): Promise<Acquired | GaveUp | { ok: true; skipped: string }>;
}
const V = (await import(pathToFileURL(join(repoRoot, 'scripts', 'verify.mjs')).href)) as VerifyModule;

const T0 = Date.parse('2026-12-07T10:00:00Z');
const MIN = 60_000;

/** A stand-in clock: sleep() waits for advance(); advance() wakes the sleepers in time order, letting each run on. */
function fakeClock(t0 = T0) {
  let t = t0;
  const sleepers: { at: number; wake: () => void }[] = [];
  const flush = () => new Promise<void>((r) => setImmediate(r));
  return {
    now: () => t,
    sleep: (ms: number) => new Promise<void>((wake) => sleepers.push({ at: t + ms, wake })),
    async advance(ms: number) {
      const end = t + ms;
      await flush();
      for (;;) {
        sleepers.sort((a, b) => a.at - b.at);
        const s = sleepers[0];
        if (!s || s.at > end) break;
        sleepers.shift();
        t = s.at;
        s.wake();
        await flush();
      }
      t = end;
      await flush();
    },
  };
}

/** Liveness by a set of pids. */
const alive = (...pids: number[]) => {
  const live = new Set(pids);
  return Object.assign((pid: number) => live.has(pid), { kill: (pid: number) => live.delete(pid), add: (pid: number) => live.add(pid) });
};

function setup(live = alive(101, 102, 103)) {
  const dir = join(testTempDir('lock-'), LOCK_FOLDER);
  const clock = fakeClock();
  const lines: string[] = [];
  const opts = (pid: number, extra: Partial<AcquireOptions> = {}): AcquireOptions => ({
    dir,
    cwd: `/w/${pid}`,
    label: 'verify --full',
    pid,
    now: clock.now,
    sleep: clock.sleep,
    isAlive: live,
    log: (l) => lines.push(`${pid}: ${l}`),
    ...extra,
  });
  const lockFile = () => (existsSync(join(dir, 'lock')) ? (JSON.parse(readFileSync(join(dir, 'lock'), 'utf8')) as { pid: number; cwd: string; label: string; since: string }) : null);
  const queue = () => readdirSync(join(dir, 'queue'));
  return { dir, clock, lines, opts, lockFile, queue, live };
}

const held = (r: Acquired | GaveUp | { ok: true; skipped: string }): Acquired => {
  if (!r.ok || !('release' in r)) throw new Error(`not held: ${JSON.stringify(r)}`);
  return r;
};

describe('verify-lock: taking and waiting', () => {
  it('takes a free lock at once and silently, records who holds it, and releases it', async () => {
    const s = setup();
    const a = held(await acquireLock(s.opts(101)));
    expect(a.waitedMs).toBe(0);
    expect(s.lines).toEqual([]);
    expect(s.lockFile()).toMatchObject({ pid: 101, cwd: '/w/101', label: 'verify --full', since: '2026-12-07T10:00:00.000Z' });
    expect(s.queue()).toEqual([]);
    a.release();
    expect(s.lockFile()).toBeNull();
    a.release(); // twice is harmless
    // Free again: the next run takes it at once.
    held(await acquireLock(s.opts(102))).release();
    expect(s.lines).toEqual([]);
  });

  it('a second run waits, says who holds it and then once a minute, and runs when the holder releases', async () => {
    const s = setup();
    const a = held(await acquireLock(s.opts(101)));
    let b: Acquired | GaveUp | undefined;
    void acquireLock(s.opts(102)).then((r) => (b = r));
    await s.clock.advance(0);
    expect(s.lines).toEqual([
      '102: verify: waiting for the verify lock (one verify at a time on this machine): held by pid 101 in /w/101 (verify --full) since 2026-12-07T10:00:00Z (0s ago). Waiting up to 60 min (HANA_VERIFY_LOCK_WAIT_MIN); HANA_VERIFY_NO_LOCK=1 runs without it.',
    ]);
    await s.clock.advance(61_000);
    expect(b).toBeUndefined();
    expect(s.lines.slice(1)).toEqual(['102: verify: still waiting for the verify lock (1m00s): held by pid 101 in /w/101 (verify --full) since 2026-12-07T10:00:00Z (1m00s ago).']);
    a.release();
    await s.clock.advance(2_000);
    expect(held(b!).waitedMs).toBe(62_000);
    expect(s.lines.at(-1)).toBe('102: verify: got the verify lock after 1m02s; running.');
    expect(s.lockFile()).toMatchObject({ pid: 102, cwd: '/w/102' });
    expect(s.queue()).toEqual([]);
    held(b!).release();
    expect(s.lockFile()).toBeNull();
  });

  it('first come, first served: a later arrival waits behind an earlier one, even when it sees the free lock first', async () => {
    const s = setup();
    const a = held(await acquireLock(s.opts(101)));
    const order: number[] = [];
    const results = new Map<number, Acquired>();
    const start = (pid: number) => void acquireLock(s.opts(pid)).then((r) => (order.push(pid), results.set(pid, held(r))));
    start(102); // looks at the lock at 0, 2, 4 … s
    await s.clock.advance(1_000);
    start(103); // at 1, 3, 5 … s
    await s.clock.advance(1_000);
    a.release(); // at 2 s, after 102 looked: 103 sees it free first, at 3 s, and leaves it to 102
    await s.clock.advance(2_500);
    expect(order).toEqual([102]);
    expect(s.lines.some((l) => l.startsWith('103: ') && l.includes('1 run ahead of this one in the queue'))).toBe(true);
    results.get(102)!.release();
    await s.clock.advance(2_000);
    expect(order).toEqual([102, 103]);
    results.get(103)!.release();
  });

  it('a waiter that died without its exit hook (SIGKILL), or is past its own deadline, is no longer in the queue', async () => {
    const s = setup();
    mkdirSync(join(s.dir, 'queue'), { recursive: true });
    const dead = join(s.dir, 'queue', `${String(T0 - 5_000).padStart(15, '0')}-0000000999-aaaa.json`);
    const expired = join(s.dir, 'queue', `${String(T0 - 4_000).padStart(15, '0')}-0000000101-bbbb.json`);
    writeFileSync(dead, JSON.stringify({ pid: 999, cwd: '/w/999', since: new Date(T0 - 5_000).toISOString(), deadline: T0 + 60 * MIN }));
    writeFileSync(expired, JSON.stringify({ pid: 101, cwd: '/w/101', since: new Date(T0 - 4_000).toISOString(), deadline: T0 - 20_000 }));
    const c = held(await acquireLock(s.opts(103)));
    expect(s.lines).toEqual([]);
    expect(s.queue()).toEqual([]);
    c.release();
  });

  it('gives up after the longest wait, says so, and leaves the queue', async () => {
    const s = setup();
    const a = held(await acquireLock(s.opts(101)));
    let b: Acquired | GaveUp | undefined;
    void acquireLock(s.opts(102, { maxWaitMs: 5 * MIN })).then((r) => (b = r));
    await s.clock.advance(5 * MIN - 2_000);
    expect(b).toBeUndefined();
    await s.clock.advance(2_000);
    expect(b).toEqual({
      ok: false,
      waitedMs: 5 * MIN,
      message:
        'verify: gave up waiting for the verify lock after 5m00s (HANA_VERIFY_LOCK_WAIT_MIN, 5 min): held by pid 101 in /w/101 (verify --full) since 2026-12-07T10:00:00Z (5m00s ago). Nothing was run.\n' +
        'Run again later. A lock that is stuck: docs/operations.md "CI and git", the verify lock.',
    });
    expect(s.queue()).toEqual([]);
    expect(s.lockFile()).toMatchObject({ pid: 101 });
    // A wait of 0 gives up at once.
    const now = await acquireLock(s.opts(103, { maxWaitMs: 0 }));
    expect(now.ok).toBe(false);
    a.release();
  });
});

describe('verify-lock: a dead or stale holder', () => {
  it('a holder whose process is gone is taken over, with a note; its late release leaves the new lock alone', async () => {
    const s = setup();
    const a = held(await acquireLock(s.opts(101)));
    s.live.kill(101);
    await s.clock.advance(3 * MIN);
    const b = held(await acquireLock(s.opts(102)));
    expect(s.lines).toEqual(['102: verify: took over the verify lock from pid 101 in /w/101 (verify --full) since 2026-12-07T10:00:00Z (3m00s ago): its process is gone.']);
    expect(s.lockFile()).toMatchObject({ pid: 102 });
    a.release();
    expect(s.lockFile()).toMatchObject({ pid: 102 });
    b.release();
  });

  it('a lock held longer than the stale limit is taken over though its process lives; under the limit it is waited for', async () => {
    const s = setup();
    const a = held(await acquireLock(s.opts(101)));
    await s.clock.advance(46 * MIN);
    // A longer limit from the environment: 46 minutes is not stale yet.
    const longer = await acquireLock(s.opts(102, { ...lockLimits({ HANA_VERIFY_LOCK_STALE_MIN: '90', HANA_VERIFY_LOCK_WAIT_MIN: '0' }) }));
    expect(longer.ok).toBe(false);
    s.lines.length = 0;
    const b = held(await acquireLock(s.opts(102, lockLimits({}))));
    expect(s.lines).toEqual(['102: verify: took over the verify lock from pid 101 in /w/101 (verify --full) since 2026-12-07T10:00:00Z (46m00s ago): it has held the lock for over 45 min (HANA_VERIFY_LOCK_STALE_MIN).']);
    a.release();
    expect(s.lockFile()).toMatchObject({ pid: 102 });
    b.release();
  });

  it('an unreadable lock file is taken over', async () => {
    const s = setup();
    mkdirSync(s.dir, { recursive: true });
    writeFileSync(join(s.dir, 'lock'), 'not json');
    const b = held(await acquireLock(s.opts(102)));
    expect(s.lines).toEqual(['102: verify: took over the verify lock from an unreadable lock file: its lock file is unreadable.']);
    b.release();
  });

  it('a takeover marker left by a process that died mid-takeover is cleared after a minute', async () => {
    const s = setup();
    const a = held(await acquireLock(s.opts(101)));
    s.live.kill(101);
    const marker = join(s.dir, 'takeover');
    writeFileSync(marker, '{}');
    utimesSync(marker, T0 / 1000, T0 / 1000); // its age is read from its mtime
    let b: Acquired | GaveUp | undefined;
    void acquireLock(s.opts(102)).then((r) => (b = r));
    await s.clock.advance(50_000);
    expect(b).toBeUndefined(); // someone else seems to be taking it over: wait
    await s.clock.advance(12_000);
    expect(b?.ok).toBe(true);
    expect(existsSync(marker)).toBe(false);
    a.release();
    held(b!).release();
  });
});

describe('verify-lock: limits and the skip switch', () => {
  it('reads the limits from the environment, 45 and 60 minutes by default', () => {
    expect(lockLimits({})).toEqual({ staleMs: DEFAULT_STALE_MIN * MIN, maxWaitMs: DEFAULT_WAIT_MIN * MIN });
    expect([DEFAULT_STALE_MIN, DEFAULT_WAIT_MIN]).toEqual([45, 60]);
    expect(lockLimits({ HANA_VERIFY_LOCK_STALE_MIN: '90', HANA_VERIFY_LOCK_WAIT_MIN: '0.5' })).toEqual({ staleMs: 90 * MIN, maxWaitMs: 30_000 });
    expect(lockLimits({ HANA_VERIFY_LOCK_WAIT_MIN: '0' }).maxWaitMs).toBe(0);
    expect(() => lockLimits({ HANA_VERIFY_LOCK_STALE_MIN: '0' })).toThrow(/HANA_VERIFY_LOCK_STALE_MIN must be a positive number of minutes/u);
    expect(() => lockLimits({ HANA_VERIFY_LOCK_WAIT_MIN: '-1' })).toThrow(/HANA_VERIFY_LOCK_WAIT_MIN must be a number of minutes/u);
    expect(() => lockLimits({ HANA_VERIFY_LOCK_WAIT_MIN: 'soon' })).toThrow(/HANA_VERIFY_LOCK_WAIT_MIN/u);
  });

  it('HANA_VERIFY_NO_LOCK=1 or --no-lock: verify runs without the lock, and says so', async () => {
    for (const v of ['1', 'true', 'YES']) expect(skipRequested({ HANA_VERIFY_NO_LOCK: v })).toBe(true);
    for (const v of [undefined, '', '0', 'no']) expect(skipRequested({ HANA_VERIFY_NO_LOCK: v })).toBe(false);
    expect(V.parseArgs([]).lock).toBe(true);
    expect(V.parseArgs(['--no-lock', '--full'])).toMatchObject({ lock: false, mode: 'full' });

    const root = gitRepo();
    const holder = held(await acquireLock({ dir: lockDir(root)!, cwd: '/w/holder', pid: process.pid }));
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    expect(await V.takeLock({ lock: true, mode: 'default' }, { root, env: { HANA_VERIFY_NO_LOCK: '1' }, log })).toEqual({ ok: true, skipped: 'HANA_VERIFY_NO_LOCK=1' });
    expect(await V.takeLock({ lock: false, mode: 'default' }, { root, env: {}, log })).toEqual({ ok: true, skipped: '--no-lock' });
    expect(lines).toEqual([
      'verify: running without the verify lock (HANA_VERIFY_NO_LOCK=1): other verify runs on this machine are not waited for.',
      'verify: running without the verify lock (--no-lock): other verify runs on this machine are not waited for.',
    ]);
    // Without the switch it waits (here: a wait of 0 gives up at once).
    const r = await V.takeLock({ lock: true, mode: 'full' }, { root, env: { HANA_VERIFY_LOCK_WAIT_MIN: '0' }, log, lockOptions: { onExit: false } });
    expect(r.ok).toBe(false);
    holder.release();
  });
});

// Two repositories, a worktree and some 25 git processes: ~20 ms each idle, a few hundred ms each under `pnpm verify`'s
// load, so 60 s rather than vitest's 5 s.
describe('verify-lock: one lock per clone', { timeout: 60_000 }, () => {
  withoutGitRepoEnv();
  it('two worktrees of one repository share the lock; an unrelated repository has its own; outside git there is none', async () => {
    const main = gitRepo();
    const wt = join(testTempDir('wt-'), 'second');
    git(main, 'worktree', 'add', '-q', wt, '-b', 'second');
    const other = gitRepo();
    expect(lockDir(main)).toBe(join(realpathSync(join(main, '.git')), LOCK_FOLDER));
    expect(lockDir(wt)).toBe(lockDir(main));
    expect(lockDir(other)).not.toBe(lockDir(main));
    expect(lockDir(testTempDir('plain-'))).toBeNull();

    const live = alive(101);
    const holder = held(await acquireLock({ dir: lockDir(main)!, cwd: main, label: 'verify, default tier', pid: 101, isAlive: live }));
    const lines: string[] = [];
    const quick = { env: { HANA_VERIFY_LOCK_WAIT_MIN: '0' }, log: (l: string) => lines.push(l), lockOptions: { onExit: false, isAlive: live } };
    const fromWorktree = await V.takeLock({ lock: true, mode: 'default' }, { root: wt, ...quick });
    expect(fromWorktree.ok).toBe(false);
    expect((fromWorktree as GaveUp).message).toContain(`held by pid 101 in ${main} (verify, default tier)`);
    const fromOther = held(await V.takeLock({ lock: true, mode: 'default' }, { root: other, ...quick }));
    expect(JSON.parse(readFileSync(join(lockDir(other)!, 'lock'), 'utf8'))).toMatchObject({ cwd: other, label: 'verify, default tier' });
    fromOther.release();
    // The label as verify writes it for --full and --quick.
    for (const mode of ['full', 'quick']) {
      const r = held(await V.takeLock({ lock: true, mode }, { root: other, ...quick }));
      expect(JSON.parse(readFileSync(join(lockDir(other)!, 'lock'), 'utf8')).label).toBe(`verify --${mode}`);
      r.release();
    }
    holder.release();
    // Nothing is left in either working tree.
    expect(git(main, 'status', '--porcelain', '--ignored')).toBe('');
    expect(git(wt, 'status', '--porcelain', '--ignored')).toBe('');
  });
});

describe('verify-lock: in real processes', () => {
  it('pidAlive: this process is alive; a finished child is not', () => {
    expect(pidAlive(process.pid)).toBe(true);
    const child = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' });
    expect(pidAlive(Number(child.stdout.trim()))).toBe(false);
    expect(pidAlive(0)).toBe(false);
  });

  const lockUrl = pathToFileURL(join(repoRoot, 'scripts', 'verify-lock.mjs')).href;
  /** A child that takes the lock in `dir` with verify's exit hooks, says "held", and idles until stopped. With
   * `own-handler` it first installs a SIGTERM handler that exits 130, as verify's run does. */
  function child(dir: string, mode = '') {
    const script = join(testTempDir('child-'), 'hold.mjs');
    writeFileSync(
      script,
      [
        `import { acquireLock } from ${JSON.stringify(lockUrl)};`,
        `if (${JSON.stringify(mode)} === 'own-handler') process.on('SIGTERM', () => process.exit(130));`,
        `const r = await acquireLock({ dir: ${JSON.stringify(dir)}, cwd: process.cwd(), label: 'child', onExit: true, pollMs: 20 });`,
        `console.log(r.ok ? 'held' : 'gave up');`,
        'setInterval(() => {}, 1000);',
      ].join('\n'),
    );
    const p = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const seen = (text: string) =>
      new Promise<void>((res, rej) => {
        const check = () => out.includes(text) && res();
        p.stdout.on('data', (d: Buffer) => ((out += d.toString()), check()));
        p.once('exit', () => rej(new Error(`child exited before "${text}": ${out}`)));
        check();
      });
    const exited = new Promise<{ code: number | null; signal: string | null }>((res) => p.once('exit', (code, signal) => res({ code, signal })));
    return { p, seen, exited };
  }

  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    it(`a holder stopped by ${sig} releases the lock and still ends by that signal`, async () => {
      const dir = join(testTempDir('sig-'), LOCK_FOLDER);
      const c = child(dir);
      await c.seen('held');
      expect(JSON.parse(readFileSync(join(dir, 'lock'), 'utf8'))).toMatchObject({ pid: c.p.pid, label: 'child' });
      c.p.kill(sig);
      expect(await c.exited).toEqual({ code: null, signal: sig });
      expect(existsSync(join(dir, 'lock'))).toBe(false);
    });
  }

  it('beside verify\'s own SIGTERM handler (stop the steps, exit 130), that handler ends the run and the exit hook releases', async () => {
    const dir = join(testTempDir('sig-'), LOCK_FOLDER);
    const c = child(dir, 'own-handler');
    await c.seen('held');
    c.p.kill('SIGTERM');
    expect(await c.exited).toEqual({ code: 130, signal: null });
    expect(existsSync(join(dir, 'lock'))).toBe(false);
  });

  it('a waiter stopped by a signal leaves the queue, and the holder keeps the lock', async () => {
    const dir = join(testTempDir('sig-'), LOCK_FOLDER);
    const holder = held(await acquireLock({ dir, cwd: '/w/holder', pid: process.pid }));
    const c = child(dir);
    await c.seen('waiting for the verify lock');
    expect(readdirSync(join(dir, 'queue'))).toHaveLength(1);
    c.p.kill('SIGINT');
    expect((await c.exited).signal).toBe('SIGINT');
    expect(readdirSync(join(dir, 'queue'))).toEqual([]);
    expect(JSON.parse(readFileSync(join(dir, 'lock'), 'utf8'))).toMatchObject({ pid: process.pid });
    holder.release();
  });

  it(`verify.mjs exits ${WAIT_EXIT_CODE} when it gives up waiting, before measuring anything; the skip switch and --plan go past the lock`, async () => {
    // A stand-in checkout with verify's own scripts (they need nothing installed) and no workspace: a run that gets
    // past the lock stops at the missing pnpm-workspace.yaml, with another exit code.
    const root = gitRepo();
    mkdirSync(join(root, 'scripts'));
    for (const f of ['verify.mjs', 'verify-lock.mjs', 'verify-stamp.mjs', 'ci-changes.mjs', 'change-reach.mjs', 'vitest-retry.mjs', 'vitest-slow.mjs', 'race-tests.mjs']) copyFileSync(join(repoRoot, 'scripts', f), join(root, 'scripts', f));
    const holder = held(await acquireLock({ dir: lockDir(root)!, cwd: '/w/holder', label: 'verify --full', pid: process.pid }));
    const env = { ...process.env };
    for (const k of ['HANA_VERIFY_NO_LOCK', 'HANA_VERIFY_LOCK_WAIT_MIN', 'HANA_VERIFY_LOCK_STALE_MIN']) delete env[k];
    const run = (args: string[], extra: Record<string, string>) => spawnSync(process.execPath, ['scripts/verify.mjs', ...args], { cwd: root, env: { ...env, ...extra }, encoding: 'utf8' });

    const gaveUp = run([], { HANA_VERIFY_LOCK_WAIT_MIN: '0' });
    expect(gaveUp.status).toBe(WAIT_EXIT_CODE);
    // "after 0s", or more on a loaded machine (a process that took half a second to its first look said "after 1s").
    expect(gaveUp.stdout).toMatch(new RegExp(`^verify: gave up waiting for the verify lock after \\d+s \\(HANA_VERIFY_LOCK_WAIT_MIN, 0 min\\): held by pid ${process.pid} in /w/holder \\(verify --full\\) since .*\\. Nothing was run\\.\\n`, 'u'));
    expect(gaveUp.stderr).toBe('');

    const bad = run([], { HANA_VERIFY_LOCK_WAIT_MIN: 'forever' });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/^verify: HANA_VERIFY_LOCK_WAIT_MIN must be/u);

    for (const [args, extra, line] of [
      [[], { HANA_VERIFY_NO_LOCK: '1' }, 'verify: running without the verify lock (HANA_VERIFY_NO_LOCK=1)'],
      [['--no-lock'], {}, 'verify: running without the verify lock (--no-lock)'],
      [['--plan'], { HANA_VERIFY_LOCK_WAIT_MIN: '0' }, null],
    ] as const) {
      const r = run([...args], { ...extra });
      expect(r.status, args.join(' ')).not.toBe(WAIT_EXIT_CODE);
      expect(r.status, args.join(' ')).not.toBe(0);
      expect(r.stderr, args.join(' ')).toMatch(/pnpm-workspace\.yaml/u);
      if (line) expect(r.stdout).toContain(line);
      else expect(r.stdout).not.toMatch(/verify lock/u);
    }
    expect(JSON.parse(readFileSync(join(lockDir(root)!, 'lock'), 'utf8'))).toMatchObject({ pid: process.pid });
    holder.release();
  });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function gitRepo(): string {
  const dir = testTempDir('repo-');
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'one');
  return dir;
}
