// The console's small parts (D1086): which envs, its arguments, the git reads, the cache, the wrangler reads.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv } from '@hana-id/env';
import type { WranglerRun } from '@hana-id/scripts/lib/deploy-check.ts';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { parseArgs } from '../src/args.ts';
import { cached, runWranglerRead } from '../src/data.ts';
import { consoleEnvs, consoleManifest } from '../src/envs.ts';
import { commitsAhead, deployTags, here, resolveCommit } from '../src/git.ts';
import { readViaWrangler } from '../src/wrangler-read.ts';
import { tempDir } from './temp.ts';

/**
 * Whether the process still runs. kill(pid, 0) also succeeds on a zombie (dead, its parent gone, not yet reaped by
 * launchd or init, which under load can lag), so ps's state Z counts as gone.
 */
function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const stat = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
  return stat !== '' && !stat.startsWith('Z');
}

/** Waits up to 2 s for the process to be gone (each SIGKILL was sent before this is called). */
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 40 && runs(pid); i++) await new Promise((r) => setTimeout(r, 50));
  return !runs(pid);
}

/**
 * Every process these tests start (console, child, grandchild) runs this: it exits once this test process is gone, so a
 * killed or crashed vitest leaves none behind. It can't hide a missed group kill: this process outlives each check.
 */
const ORPHAN_GUARD = `setInterval(() => { try { process.kill(${process.pid}, 0); } catch { process.exit(1); } }, 500);`;
/** The grandchild (wrangler's place): ignores SIGTERM, as a stuck wrangler might. */
const STUCK_GRANDCHILD = `process.on("SIGTERM", () => {}); ${ORPHAN_GUARD}`;

/** What the test now running started: afterEach kills it, after a pass, a failure or vitest's timeout alike. */
const started: { pids: number[]; groups: number[] } = { pids: [], groups: [] };
afterEach(() => {
  const kill = (target: number) => {
    try {
      process.kill(target, 'SIGKILL');
    } catch {
      // gone
    }
  };
  for (const g of started.groups.splice(0)) if (g > 1) kill(-g);
  for (const p of started.pids.splice(0)) if (p > 1) kill(p);
});

const m = loadEnv('sandbox-dev');
const sandboxText = JSON.stringify(m);

describe('consoleManifest and consoleEnvs', () => {
  it('a deployed testnet env only: never local*, never another network, never a bad name', () => {
    const text = (env: string) => (env === 'sandbox-dev' ? sandboxText : env === 'mainnet-x' ? JSON.stringify({ ...m, network: 'mainnet' }) : env === 'broken' ? '{' : null);
    expect('m' in consoleManifest('sandbox-dev', text)).toBe(true);
    expect(consoleManifest('mainnet-x', text)).toEqual({ why: 'envs/mainnet-x.json is not a testnet env' });
    expect(consoleManifest('local', text)).toMatchObject({ why: expect.stringMatching(/never deployed/u) });
    expect(consoleManifest('broken', text)).toEqual({ why: 'envs/broken.json is not JSON' });
    expect(consoleManifest('nope', text)).toEqual({ why: 'envs/nope.json does not exist' });
    expect(consoleManifest('../.env', text)).toMatchObject({ why: expect.stringMatching(/^not an env name/u) });
    expect(consoleEnvs({ list: () => ['sandbox-dev.json', 'mainnet-x.json', 'local.json', 'broken.json', 'README.md'], readText: text })).toEqual(['sandbox-dev']);
  });
  it('the real envs folder lists sandbox-dev', () => {
    expect(consoleEnvs()).toContain('sandbox-dev');
  });
});

describe('parseArgs', () => {
  it.each([
    [[], { env: null, port: null, help: false, sign: false }],
    [['sandbox-dev'], { env: 'sandbox-dev', port: null, help: false, sign: false }],
    [['sandbox-dev', '--port', '5000'], { env: 'sandbox-dev', port: 5000, help: false, sign: false }],
    [['--port=5001'], { env: null, port: 5001, help: false, sign: false }],
    [['-h'], { env: null, port: null, help: true, sign: false }],
    // Signing is on only when asked for by name.
    [['sandbox-dev', '--sign'], { env: 'sandbox-dev', port: null, help: false, sign: true }],
  ])('%j', (argv, want) => expect(parseArgs(argv)).toEqual(want));
  it.each([[['--port', '80']], [['--port', 'x']], [['--port']], [['--host', '0.0.0.0']], [['a', 'b']], [['--sign=yes']], [['--signing']], [['-s']]])('refuses %j', (argv) => {
    expect(parseArgs(argv)).toHaveProperty('error');
  });
});

describe('the git reads', () => {
  const ok = (s: string) => ({ status: 0, stdout: `${s}\n` });
  it('here: HEAD, branch, changes, origin/develop', () => {
    const git: GitRun = (a) => (a[0] === 'status' ? ok(' M x') : a.includes('--abbrev-ref') ? ok('HEAD') : a.includes('refs/remotes/origin/develop^{commit}') ? { status: 1, stdout: '' } : ok('a'.repeat(40)));
    expect(here(git)).toEqual({ head: 'a'.repeat(40), branch: null, dirty: true, develop: null });
  });
  it('deployTags: the env\'s tags only, peeled commit, PR count and decisions', () => {
    const rec = (name: string, obj: string, peeled: string, subject: string, body = '') => [name, obj, peeled, '2026-12-16T11:00:35+08:00', subject, body].join('\x1f') + '\x1e';
    const out = [
      rec('sandbox-dev-2026-12-16', 'b'.repeat(40), 'c'.repeat(40), 'sandbox-dev deploy 2026-12-16: 10 pull requests merged since x', 'PRs\n\nDecisions: D263, D976, x1'),
      rec('sandbox-dev-2026-12-16-hotfix', 'd'.repeat(40), '', 'not a deploy tag'),
      rec('sandbox-dev-2026-12-15', 'e'.repeat(40), '', 'sandbox-dev deploy 2026-12-15: 1 pull request merged since y'),
    ].join('\n');
    let argv: string[] = [];
    const tags = deployTags((a) => ((argv = a), ok(out)), 'sandbox-dev');
    expect(argv.at(-1)).toBe('refs/tags/sandbox-dev-*');
    expect(tags).toEqual([
      { name: 'sandbox-dev-2026-12-16', commit: 'c'.repeat(40), at: '2026-12-16T11:00:35+08:00', subject: 'sandbox-dev deploy 2026-12-16: 10 pull requests merged since x', prs: 10, decisions: ['D263', 'D976'] },
      { name: 'sandbox-dev-2026-12-15', commit: 'e'.repeat(40), at: '2026-12-16T11:00:35+08:00', subject: 'sandbox-dev deploy 2026-12-15: 1 pull request merged since y', prs: 1, decisions: [] },
    ]);
    expect(deployTags(() => ({ status: 1, stdout: '' }), 'sandbox-dev')).toEqual([]);
  });
  it('resolveCommit takes hex only; commitsAhead a number only', () => {
    let called = false;
    expect(resolveCommit(() => ((called = true), ok('x')), '--upload-pack=evil')).toBeNull();
    expect(called).toBe(false);
    expect(resolveCommit(() => ok('f'.repeat(40)), 'f'.repeat(12))).toBe('f'.repeat(40));
    expect(commitsAhead(() => ok('7'), 'a', 'b')).toBe(7);
    expect(commitsAhead(() => ok('x'), 'a', 'b')).toBeNull();
  });
});

describe('cached', () => {
  it('shares a read in flight, keeps it for the ttl after it ends, forgets a failure', async () => {
    let t = 0;
    const c = cached<number>(1000, () => t);
    let n = 0;
    let release!: () => void;
    const slow = () => new Promise<number>((r) => (release = () => r(++n)));
    const a = c('k', slow);
    const b = c('k', slow);
    release();
    expect(await a).toBe(1);
    expect(await b).toBe(1);
    t = 999;
    expect(await c('k', async () => ++n)).toBe(1);
    t = 2000;
    expect(await c('k', async () => ++n)).toBe(2);
    await expect(c('x', async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    await Promise.resolve();
    expect(await c('x', async () => 5)).toBe(5);
  });
  it('a ttl of 0 still shares the read in flight', { retry: 0 }, async () => {
    const c = cached<number>(0);
    let n = 0;
    const f = () => new Promise<number>((r) => setTimeout(() => r(++n), 5));
    const [a, b] = await Promise.all([c('k', f), c('k', f)]);
    expect([a, b]).toEqual([1, 1]);
    expect(await c('k', f)).toBe(2);
  });
});

describe('runWranglerRead: a child that prints one JSON line', () => {
  const child = (body: string) => {
    const f = join(tempDir(), 'child.mjs');
    writeFileSync(f, body);
    return f;
  };
  it('returns what it printed last; its error becomes the rejection', async () => {
    expect(await runWranglerRead('sandbox-dev', { execArgv: [], file: child('console.log("noise"); console.log(JSON.stringify({ env: process.argv[2] }));') })).toEqual({ env: 'sandbox-dev' });
    await expect(runWranglerRead('x', { execArgv: [], file: child('console.log(JSON.stringify({ error: "not an env" })); process.exitCode = 1;') })).rejects.toThrow('not an env');
    await expect(runWranglerRead('x', { execArgv: [], file: child('process.exit(2)') })).rejects.toThrow('the wrangler reads failed (exit 2)');
  });
  it('a child over its time is stopped', async () => {
    await expect(runWranglerRead('x', { execArgv: [], timeoutMs: 100, file: child('setTimeout(() => {}, 10000)') })).rejects.toThrow(/stopped \(SIGTERM\)/u);
  });

  // PR 441's review, L4: wrangler is the child's child; the time limit stops the whole group, so none is left running.
  it('on the time limit the whole process group goes, grandchild included', { retry: 0 }, async () => {
    const pidFile = join(tempDir(), 'grandchild.pid');
    const body = `
      import { spawn, spawnSync } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const g = spawn(process.execPath, ['-e', '${STUCK_GRANDCHILD}'], { stdio: 'ignore' });
      writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
      process.on('SIGTERM', () => process.exit(0));
      ${ORPHAN_GUARD}
    `;
    const f = join(tempDir(), 'parent.mjs');
    writeFileSync(f, body);
    // The grandchild ignores SIGTERM, as a stuck wrangler might: the group's SIGKILL after the grace ends it.
    await expect(runWranglerRead('x', { execArgv: [], timeoutMs: 500, graceMs: 200, file: f })).rejects.toThrow(/stopped/u);
    const gpid = Number(readFileSync(pidFile, 'utf8'));
    started.pids.push(gpid);
    expect(await gone(gpid)).toBe(true);
  });
});

describe('the terminal closing stops a running wrangler read (PR 441\'s follow-up, 5)', () => {
  /**
   * A console with one read running, whose child starts a grandchild (wrangler's place) that ignores SIGTERM, as a stuck
   * one might. As in main.ts, the stop handlers are in place before the read starts (main.ts starts a read only on a
   * request, after them): a console that started the read first could take the signal before its handlers, under load,
   * and be ended by the signal's default action with the read left running, which is what this test once did.
   */
  async function consoleWithRead(stopBody: string) {
    const dir = tempDir();
    const pidFile = join(dir, 'grandchild.pid');
    const childPidFile = join(dir, 'child.pid');
    const stoppedFile = join(dir, 'stopped');
    const childFile = join(dir, 'child.mjs');
    writeFileSync(
      childFile,
      `import { spawn } from 'node:child_process';
       import { writeFileSync } from 'node:fs';
       writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid));
       const g = spawn(process.execPath, ['-e', '${STUCK_GRANDCHILD}'], { stdio: 'ignore' });
       writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
       ${ORPHAN_GUARD}`,
    );
    const consoleFile = join(dir, 'console.mts');
    writeFileSync(
      consoleFile,
      `import { writeFileSync } from 'node:fs';
       import { onStopSignals, runWranglerRead } from ${JSON.stringify(join(import.meta.dirname, '..', 'src', 'data.ts'))};
       onStopSignals(() => {
         writeFileSync(${JSON.stringify(stoppedFile)}, '');
         ${stopBody}
       });
       runWranglerRead('x', { execArgv: [], file: ${JSON.stringify(childFile)}, timeoutMs: 60_000 }).catch(() => {});
       ${ORPHAN_GUARD}`,
    );
    const proc = spawn(process.execPath, ['--import', 'tsx', consoleFile], { cwd: join(import.meta.dirname, '..'), stdio: 'ignore' });
    if (proc.pid) started.pids.push(proc.pid);
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => proc.on('exit', (code, signal) => r({ code, signal })));
    // The pid file can be seen before its pid is written: wait for a whole pid.
    let gpid = 0;
    for (let i = 0; i < 200 && !(gpid > 0); i++) {
      if (existsSync(pidFile)) gpid = Number(readFileSync(pidFile, 'utf8'));
      if (!(gpid > 0)) await new Promise((r) => setTimeout(r, 50));
    }
    expect(gpid).toBeGreaterThan(0);
    // The child leads the read's group (it writes its pid before it starts the grandchild).
    started.groups.push(Number(readFileSync(childPidFile, 'utf8')));
    started.pids.push(gpid);
    expect(runs(gpid)).toBe(true);
    return { proc, exited, gpid, stopped: () => existsSync(stoppedFile) };
  }

  it.each(['SIGHUP', 'SIGINT', 'SIGTERM'] as const)('%s: the read\'s whole process group goes', { retry: 0, timeout: 20_000 }, async (sig) => {
    // Its stop ends the console after the grace (main.ts's ends once the reads' groups are gone).
    const c = await consoleWithRead('setTimeout(() => process.exit(0), 1_500);');
    c.proc.kill(sig);
    expect(await c.exited).toEqual({ code: 0, signal: null });
    expect(await gone(c.gpid)).toBe(true);
  });

  it.each([
    ['SIGINT', 'SIGINT', 130],
    ['SIGHUP', 'SIGTERM', 143],
  ] as const)('%s, then %s within the grace: the console ends at once, the group SIGKILLed first', { retry: 0, timeout: 20_000 }, async (first, second, code) => {
    const c = await consoleWithRead('');
    c.proc.kill(first);
    for (let i = 0; i < 200 && !c.stopped(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(c.stopped()).toBe(true);
    c.proc.kill(second);
    expect(await c.exited).toEqual({ code, signal: null });
    expect(await gone(c.gpid)).toBe(true);
  });

  it('a console that exits within the grace still leaves no read behind', { retry: 0, timeout: 20_000 }, async () => {
    const c = await consoleWithRead('process.exit(0);');
    c.proc.kill('SIGTERM');
    expect(await c.exited).toEqual({ code: 0, signal: null });
    expect(await gone(c.gpid)).toBe(true);
  });
});

const VID = '11111111-2222-3333-4444-555555555555';
const BUILD = 'c8ff3d79263e';

/** wrangler as deploy-check's tests fake it: one version at 100 %, a HANA_BUILD var among others that must not leak. */
function fakeWrangler(over: { status?: number } = {}): { run: WranglerRun; calls: { app: string; argv: string[]; env: Record<string, string> }[] } {
  const calls: { app: string; argv: string[]; env: Record<string, string> }[] = [];
  const run: WranglerRun = (app, argv, env) => {
    calls.push({ app, argv, env });
    if (over.status) return { status: over.status, stdout: '', stderr: 'Not logged in.' };
    if (argv[0] === 'deployments') return { status: 0, stdout: JSON.stringify({ author_email: 'someone@example.com', versions: [{ version_id: VID, percentage: 100 }] }), stderr: '' };
    return { status: 0, stdout: JSON.stringify({ resources: { bindings: [{ type: 'plain_text', name: 'STAFF_EMAILS', text: 'staff@example.com' }, { type: 'plain_text', name: 'HANA_BUILD', text: BUILD }] } }), stderr: '' };
  };
  return { run, calls };
}

describe('readViaWrangler', () => {
  it('the admin and watchdog builds, each database\'s waiting migrations; nothing but the build var is kept', () => {
    const w = fakeWrangler();
    const lists: string[][] = [];
    const r = readViaWrangler(m, {
      wrangler: w.run,
      pnpm: (_dir, argv) => (lists.push(argv), { status: 0, output: argv.join(' ').includes(m.cloudflare.d1Name) ? 'Migrations to be applied:\n│ 0042_new.sql │' : '✅ No migrations to apply!' }),
      hasConfig: () => true,
      shellEnv: {},
      now: () => Date.parse('2026-12-16T06:00:00Z'),
    });
    expect(r.pieces).toEqual([
      { name: 'admin worker', build: BUILD, problem: null },
      { name: 'watchdog worker', build: BUILD, problem: null },
    ]);
    expect(r.databases.find((d) => d.db === m.cloudflare.d1Name)).toMatchObject({ pending: ['0042_new.sql'], problem: null });
    expect(r.databases.every((d) => d.db === m.cloudflare.d1Name || (d.pending?.length === 0 && d.problem === null))).toBe(true);
    // Read-only commands only, on the manifest's account.
    for (const c of w.calls) {
      expect(['deployments', 'versions']).toContain(c.argv[0]);
      expect(c.env).toEqual({ CLOUDFLARE_ACCOUNT_ID: m.cloudflare.accountId });
    }
    for (const l of lists) expect(l).toEqual(expect.arrayContaining(['migrations', 'list', '--remote']));
    expect(JSON.stringify(r)).not.toMatch(/staff@example\.com|someone@example\.com/u);
  });

  it('not logged in: each read says so; a shell on another account: nothing is run', () => {
    const r = readViaWrangler(m, { wrangler: fakeWrangler({ status: 1 }).run, pnpm: () => ({ status: 1, output: 'Not logged in' }), hasConfig: () => true, shellEnv: {} });
    expect(r.pieces.every((p) => p.build === null && /failed \(exit 1\)/u.test(p.problem ?? ''))).toBe(true);
    expect(r.databases.every((d) => d.pending === null && /failed \(exit 1\)/u.test(d.problem ?? ''))).toBe(true);
    const w = fakeWrangler();
    let listed = 0;
    const other = readViaWrangler(m, { wrangler: w.run, pnpm: () => (listed++, { status: 0, output: '' }), hasConfig: () => true, shellEnv: { CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32) } });
    expect(w.calls).toEqual([]);
    expect(listed).toBe(0);
    expect(other.pieces.every((p) => p.problem !== null)).toBe(true);
  });
});

describe('stop signals while the console deploys', () => {
  /**
   * A console whose deploy is busy until its stop runs out (`exitAfterMs` after the first signal); it exits 0 then. The
   * child writes a ready file once its handlers are in place, and the test waits for it rather than a fixed sleep: a
   * signal sent before them would end the child by the signal's default action, as it once did under load.
   */
  async function busyConsole(exitAfterMs = 2_500) {
    const dir = tempDir();
    const stoppedFile = join(dir, 'stopped');
    const readyFile = join(dir, 'ready');
    const file = join(dir, 'busy.mts');
    writeFileSync(
      file,
      `import { writeFileSync } from 'node:fs';
       import { onStopSignals } from ${JSON.stringify(join(import.meta.dirname, '..', 'src', 'data.ts'))};
       onStopSignals(() => {
         writeFileSync(${JSON.stringify(stoppedFile)}, '');
         setTimeout(() => process.exit(0), ${exitAfterMs});
       }, { busy: () => true });
       writeFileSync(${JSON.stringify(readyFile)}, '');
       ${ORPHAN_GUARD}`,
    );
    const proc = spawn(process.execPath, ['--import', 'tsx', file], { cwd: join(import.meta.dirname, '..'), stdio: 'ignore' });
    if (proc.pid) started.pids.push(proc.pid);
    let exitedEarly = false;
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) =>
      proc.on('exit', (code, signal) => ((exitedEarly = true), r({ code, signal }))),
    );
    // Up to 15 s for tsx to load under load; the child's exit ends the wait early.
    for (let i = 0; i < 300 && !existsSync(readyFile) && !exitedEarly; i++) await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(readyFile)).toBe(true);
    return { proc, exited, stopped: () => existsSync(stoppedFile) };
  }

  it("one Ctrl-C passed on twice (the terminal's and pnpm's) lets the deploy stop and end on its own", { retry: 0, timeout: 30_000 }, async () => {
    const c = await busyConsole();
    c.proc.kill('SIGINT');
    c.proc.kill('SIGINT');
    expect(await c.exited).toEqual({ code: 0, signal: null });
    expect(c.stopped()).toBe(true);
  });

  it('Ctrl-C pressed again after a second quits at once', { retry: 0, timeout: 30_000 }, async () => {
    // The stop outlasts the test, so only the second press can end the console, however slow the machine.
    const c = await busyConsole(60_000);
    c.proc.kill('SIGINT');
    for (let i = 0; i < 500 && !c.stopped(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(c.stopped()).toBe(true);
    await new Promise((r) => setTimeout(r, 1_200));
    c.proc.kill('SIGINT');
    expect(await c.exited).toEqual({ code: 130, signal: null });
  });
});

describe('ignoreOutputErrors', () => {
  it('a write error on a closed terminal no longer throws; added once', async () => {
    const { EventEmitter } = await import('node:events');
    const { ignoreOutputErrors } = await import('../src/data.ts');
    const out = new EventEmitter();
    expect(() => out.emit('error', new Error('EPIPE'))).toThrow('EPIPE');
    ignoreOutputErrors([out]);
    ignoreOutputErrors([out]);
    expect(out.listenerCount('error')).toBe(1);
    expect(() => out.emit('error', new Error('EIO'))).not.toThrow();
  });
});
