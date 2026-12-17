// The Deploy button's layer (./src/deploy.ts): it runs the same deployAll / deployEnv the terminal runs, with the page
// answering their question. Stand-ins for the two libraries (and, below, the real deployAll with stand-ins for git,
// wrangler and the rest): no test runs wrangler, pnpm or anything on the network. What is checked: the argv and deps
// each run gets (strict Workers, no terminal); the tokens; the answer bound to the question and its plan's code; one run
// at a time (in memory, the records, a lock file); no input that reaches a command unchecked; what the page gets (the
// run's own lines, redacted); a strict stop ends the run there with the terminal's command; and the terminal path
// unchanged.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv, manifestPath } from '@hana-id/env';
import { adminFeedLine, usageCaptureLine } from '@hana-id/env/gen-report';
import type { DeployAllDeps } from '@hana-id/scripts/lib/deploy-all.ts';
import { type Cmd, type DeployEnvDeps, type GitRun, type RunResult, judgeCommand, showCmd } from '@hana-id/scripts/lib/deploy-env.ts';
import { workerSecretNames } from '@hana-id/scripts/lib/env-secrets.ts';
import { type Recorder, createRecorder } from '@hana-id/scripts/lib/run-record.ts';
import { describe, expect, it } from 'vitest';
import { renderRun } from '../public/render.js';
import { LOCK_FILE, deployController, dropLock, nextActions, pipedRun, takeLock } from '../src/deploy.ts';
import { consoleActions, deployRunning } from '../src/data.ts';
import { readRuns } from '../src/runs.ts';
import { tempDir } from './temp.ts';

const ENV = 'sandbox-dev';
const CODE = 'sandbox-dev-7f3a2c';
const QUESTION = `\nType the code (${CODE}) or the env name (${ENV}) to go on: `;
/** A made-up Cloudflare token and NEAR key, built here so no fake is written in this file (.gitleaks.toml). */
const CF_TOKEN = ['cf', 'Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5h6J7k8L9z0'].join('_');
const NEAR_KEY = `ed25519:${'5JueXZhEEVqGVT5powZ5twyPP'.repeat(3)}`;

const tick = () => new Promise((r) => setTimeout(r, 5));
async function until(f: () => boolean, ms = 3_000): Promise<void> {
  for (let t = 0; t < ms && !f(); t += 5) await tick();
  expect(f()).toBe(true);
}

/** A recorder that keeps what it is given. */
function fakeRecorder(): { make: (c: string) => Recorder; made: string[]; logged: string[]; events: unknown[]; finished: number[] } {
  const made: string[] = [];
  const logged: string[] = [];
  const events: unknown[] = [];
  const finished: number[] = [];
  return {
    made,
    logged,
    events,
    finished,
    make: (c) => {
      made.push(c);
      return { onEvent: (e) => events.push(e), log: (l) => logged.push(l), logDir: () => '/nowhere', id: () => '20261217T060000Z-deploy-all-abcdef', finish: (x) => finished.push(x) };
    },
  };
}

/** A controller with stand-in libraries that record their calls and wait on `gate` when told. */
function setup(o: { elsewhere?: boolean; lockDir?: string; alive?: (pid: number) => boolean; questionMs?: number } = {}) {
  const rec = fakeRecorder();
  const all: { argv: readonly string[]; deps: DeployAllDeps }[] = [];
  const env: { argv: readonly string[]; deps: DeployEnvDeps }[] = [];
  const answers: string[] = [];
  let release: (code: number) => void = () => undefined;
  let script: (deps: DeployAllDeps & DeployEnvDeps) => Promise<number> = async () => 0;
  let n = 0;
  const lockDir = o.lockDir ?? tempDir();
  const c = deployController({
    envs: () => [ENV, 'sandbox-x'],
    runningElsewhere: () => o.elsewhere ?? false,
    recorder: rec.make as never,
    lockDir: () => lockDir,
    alive: o.alive ?? (() => false),
    pid: 4242,
    random: () => `tok${++n}`.padEnd(43, 'x'),
    echo: () => undefined,
    ...(o.questionMs ? { questionMs: o.questionMs } : {}),
    deployAll: async (argv, deps) => {
      all.push({ argv, deps: deps! });
      return script(deps as DeployAllDeps & DeployEnvDeps);
    },
    deployEnv: async (argv, deps) => {
      env.push({ argv, deps: deps! });
      return script(deps as DeployAllDeps & DeployEnvDeps);
    },
  });
  return {
    c,
    rec,
    all,
    env,
    answers,
    lockDir,
    /** The next runs ask `questions` in turn, log `lines`, then wait for `finish`. */
    script: (f: (deps: DeployAllDeps & DeployEnvDeps) => Promise<number>) => {
      script = f;
    },
    held: () =>
      new Promise<number>((r) => {
        release = r;
      }),
    finish: (code = 0) => release(code),
  };
}
const startBody = (kind = 'deploy', extra: object = {}) => ({ env: ENV, kind, ...extra });

describe('start: only the page holding the token, a known env and action, one run at a time', () => {
  it('runs deployAll([env]) with the strict Workers, a page question, no terminal, the deploy:all record', async () => {
    const s = setup();
    const token = s.c.state(ENV).token;
    expect(s.c.start(startBody(), token)).toEqual({ ok: true, id: expect.any(String) });
    await until(() => s.all.length === 1);
    const { argv, deps } = s.all[0]!;
    expect(argv).toEqual([ENV]);
    expect(deps.strictWorkers).toBe(true);
    expect(deps.interactive!()).toBe(true);
    expect(deps.envDeps!.run).toBe(pipedRun);
    expect(deps.envDeps!.logDir!()).toBe('/nowhere');
    expect(s.rec.made).toEqual(['deploy:all']);
    await until(() => s.c.state(ENV).run?.done === true);
    expect(s.rec.finished).toEqual([0]);
    expect(s.c.state(ENV).run).toMatchObject({ exit: 0, token: null, recordId: '20261217T060000Z-deploy-all-abcdef' });
  });

  it('a resume runs deploy:env --strict --from <step>; the checks deploy:env --only <the three checks>; both the deploy:env record', async () => {
    const s = setup();
    expect(s.c.start(startBody('resume', { from: 'pages' }), s.c.state(ENV).token)).toMatchObject({ ok: true });
    await until(() => s.c.state(ENV).run?.done === true);
    expect(s.c.start(startBody('checks'), s.c.state(ENV).token)).toMatchObject({ ok: true });
    await until(() => s.env.length === 2 && s.c.state(ENV).run?.done === true);
    expect(s.env.map((e) => e.argv)).toEqual([
      [ENV, '--strict', '--from', 'pages'],
      [ENV, '--only', 'check,check-watchdog,check-near-reviewed'],
    ]);
    expect(s.env[0]!.deps.run).toBe(pipedRun);
    expect(s.env[0]!.deps.interactive!()).toBe(true);
    expect(s.rec.made).toEqual(['deploy:env', 'deploy:env']);
  });

  it('refused without the action token, or with one already used (a new one after each start)', async () => {
    const s = setup();
    const first = s.c.state(ENV).token;
    for (const t of [undefined, '', 'guess', `${first}x`]) expect(s.c.start(startBody(), t), String(t)).toEqual({ ok: false, status: 403, why: 'reload the page and try again' });
    expect(s.c.start(startBody(), first)).toMatchObject({ ok: true });
    await until(() => s.c.state(ENV).run?.done === true);
    expect(s.c.start(startBody(), first)).toMatchObject({ ok: false, status: 403 });
    expect(s.all).toHaveLength(1);
  });

  it('no page input reaches a command unchecked: the env from the fixed list, the action and step from fixed lists', () => {
    const s = setup();
    const t = () => s.c.state(ENV).token;
    for (const [body, why] of [
      [{ env: 'sandbox-dev; rm -rf ~', kind: 'deploy' }, 'unknown env'],
      [{ env: '../../.secrets', kind: 'deploy' }, 'unknown env'],
      [{ env: ['sandbox-dev'], kind: 'deploy' }, 'unknown env'],
      [{ env: 'mainnet', kind: 'deploy' }, 'unknown env'],
      [{ env: ENV, kind: 'deploy --yes' }, 'unknown action'],
      [{ env: ENV, kind: 'resume' }, 'unknown step'],
      [{ env: ENV, kind: 'resume', from: 'files --only api' }, 'unknown step'],
      [{ env: ENV, kind: 'resume', from: 'install' }, 'unknown step'],
      [{ env: ENV, kind: 'deploy', from: 'api' }, 'unknown step'],
      [{ env: ENV, kind: 'checks', from: 'check' }, 'unknown step'],
      ['sandbox-dev', 'unknown env'],
      [null, 'unknown env'],
    ] as const) {
      expect(s.c.start(body, t()), JSON.stringify(body)).toEqual({ ok: false, status: 400, why });
    }
    expect(s.all).toEqual([]);
    expect(s.env).toEqual([]);
  });

  it('a second concurrent run is refused, here (any env) and while a deploy is recorded as running in a terminal', { retry: 0 }, async () => {
    const s = setup();
    const held = s.held();
    s.script(() => held);
    expect(s.c.start(startBody(), s.c.state(ENV).token)).toMatchObject({ ok: true });
    expect(s.c.busy()).toBe(true);
    expect(s.c.start(startBody(), s.c.state(ENV).token)).toEqual({ ok: false, status: 409, why: 'a deploy runs already (sandbox-dev)' });
    expect(s.c.start({ env: 'sandbox-x', kind: 'checks' }, s.c.state(ENV).token)).toMatchObject({ ok: false, status: 409 });
    expect(s.c.state('sandbox-x').busy).toBe(ENV);
    s.finish(0);
    await s.c.idle();
    expect(s.c.busy()).toBe(false);
    const t = setup({ elsewhere: true });
    expect(t.c.start(startBody(), t.c.state(ENV).token)).toEqual({ ok: false, status: 409, why: 'a deploy runs in a terminal now' });
    expect(t.all).toEqual([]);
  });

  it('the lock file: another live console holding it refuses; a dead one\'s is taken over; it goes when the run ends', async () => {
    const dir = tempDir();
    const file = join(dir, LOCK_FILE);
    writeFileSync(file, '777\n', { mode: 0o600 });
    const live = setup({ lockDir: dir, alive: (p) => p === 777 });
    expect(live.c.start(startBody(), live.c.state(ENV).token)).toEqual({ ok: false, status: 409, why: 'another deploy console is deploying this env' });
    expect(live.all).toEqual([]);
    const s = setup({ lockDir: dir, alive: () => false });
    const held = s.held();
    s.script(() => held);
    expect(s.c.start(startBody(), s.c.state(ENV).token)).toMatchObject({ ok: true });
    expect(readFileSync(file, 'utf8')).toBe('4242\n');
    expect((await import('node:fs')).statSync(file).mode & 0o777).toBe(0o600);
    s.finish(1);
    await s.c.idle();
    expect(existsSync(file)).toBe(false);
    // The helpers on their own.
    expect(takeLock(file, 1, () => true)).toBe(true);
    expect(takeLock(file, 2, () => true)).toBe(false);
    dropLock(file, 2);
    expect(existsSync(file)).toBe(true);
    dropLock(file, 1);
    expect(existsSync(file)).toBe(false);
  });

  it('a run that throws ends with its error redacted, the lock gone, and the next start allowed', async () => {
    const s = setup();
    s.script(async () => {
      throw new Error(`wrangler said CLOUDFLARE_API_TOKEN=${CF_TOKEN}`);
    });
    s.c.start(startBody(), s.c.state(ENV).token);
    await until(() => s.c.state(ENV).run?.done === true);
    const r = s.c.state(ENV).run!;
    expect(r.exit).toBe(1);
    expect(r.error).not.toContain(CF_TOKEN);
    expect(r.error).toContain('[redacted]');
    expect(s.rec.finished).toEqual([1]);
    expect(existsSync(join(s.lockDir, LOCK_FILE))).toBe(false);
    s.script(async () => 0);
    expect(s.c.start(startBody(), s.c.state(ENV).token)).toMatchObject({ ok: true });
  });
});

describe('the question: answered by the page, bound to the run, the question and its plan', () => {
  async function asking(questions: string[]) {
    const s = setup();
    const got: string[] = [];
    s.script(async (deps) => {
      for (const q of questions) got.push(await deps.ask!(q));
      return 0;
    });
    s.c.start(startBody(), s.c.state(ENV).token);
    await until(() => s.c.state(ENV).run?.question !== null);
    return { ...s, got };
  }

  it('the page sees the code and the env name; the right run token, question and code answer it', async () => {
    const s = await asking([QUESTION]);
    const r = s.c.state(ENV).run!;
    expect(r.question).toEqual({ id: expect.any(String), code: CODE, env: ENV });
    expect(r.token).toMatch(/^tok/u);
    const body = { id: r.id, question: r.question!.id, code: CODE, answer: CODE };
    expect(s.c.answer(body, 'guess')).toEqual({ ok: false, status: 403, why: 'reload the page and try again' });
    expect(s.c.answer(body, s.c.state(ENV).token)).toMatchObject({ ok: false, status: 403 });
    expect(s.c.answer({ ...body, id: 'other' }, r.token!)).toMatchObject({ ok: false, status: 409 });
    expect(s.c.answer({ ...body, question: 'old' }, r.token!)).toEqual({ ok: false, status: 409, why: 'that question is not waiting any more' });
    expect(s.c.answer({ ...body, answer: 42 }, r.token!)).toMatchObject({ ok: false, status: 400 });
    expect(s.got).toEqual([]);
    expect(s.c.answer(body, r.token!)).toEqual({ ok: true });
    await until(() => s.c.state(ENV).run?.done === true);
    expect(s.got).toEqual([CODE]);
    // The question and its code never go into the run record's text.
    expect(s.rec.logged.join('\n')).not.toContain(CODE);
  });

  it('a stale plan is refused: an answer naming another code than the question\'s is not passed on', async () => {
    const s = await asking([QUESTION]);
    const r = s.c.state(ENV).run!;
    for (const code of ['sandbox-dev-000000', null, undefined]) {
      expect(s.c.answer({ id: r.id, question: r.question!.id, code, answer: ENV }, r.token!), String(code)).toEqual({ ok: false, status: 409, why: 'the plan changed since you read it: read the new one' });
    }
    expect(s.got).toEqual([]);
    expect(s.c.state(ENV).run!.question).not.toBeNull();
  });

  it('two confirmations: the second question has its own id and code; an answer to the first is refused', async () => {
    const second = `\nType the code (sandbox-dev-0a1b2c) or the env name (${ENV}) to go on: `;
    const s = await asking([QUESTION, second]);
    const r1 = s.c.state(ENV).run!;
    const q1 = r1.question!;
    expect(s.c.answer({ id: r1.id, question: q1.id, code: CODE, answer: ENV }, r1.token!)).toEqual({ ok: true });
    await until(() => s.c.state(ENV).run?.question?.code === 'sandbox-dev-0a1b2c');
    const q2 = s.c.state(ENV).run!.question!;
    expect(q2.id).not.toBe(q1.id);
    expect(s.c.answer({ id: r1.id, question: q1.id, code: CODE, answer: ENV }, r1.token!)).toMatchObject({ ok: false, status: 409 });
    expect(s.c.answer({ id: r1.id, question: q2.id, code: CODE, answer: ENV }, r1.token!)).toMatchObject({ ok: false, status: 409, why: 'the plan changed since you read it: read the new one' });
    expect(s.c.answer({ id: r1.id, question: q2.id, code: 'sandbox-dev-0a1b2c', answer: 'sandbox-dev-0a1b2c' }, r1.token!)).toEqual({ ok: true });
    await until(() => s.c.state(ENV).run?.done === true);
    expect(s.got).toEqual([ENV, 'sandbox-dev-0a1b2c']);
  });

  it("deploy:env's question (the env name only) has no code: the answer needs none", async () => {
    const s = await asking([`\nThis deploys 6576104a9541 to ${ENV}. Type the env name (${ENV}) to go on: `]);
    const r = s.c.state(ENV).run!;
    expect(r.question!.code).toBeNull();
    expect(s.c.answer({ id: r.id, question: r.question!.id, answer: ENV }, r.token!)).toEqual({ ok: true });
    await until(() => s.got.length === 1);
    expect(s.got).toEqual([ENV]);
  });

  it('Stop answers nothing (the library stops, nothing changed); it works only at a question', async () => {
    const s = await asking([QUESTION, QUESTION]);
    const r = s.c.state(ENV).run!;
    expect(s.c.stop({ id: r.id }, 'guess')).toMatchObject({ ok: false, status: 403 });
    expect(s.c.stop({ id: r.id }, r.token!)).toEqual({ ok: true });
    await until(() => s.got.length === 1);
    expect(s.got).toEqual(['']);
    const t = setup();
    const held = t.held();
    t.script(() => held);
    t.c.start(startBody(), t.c.state(ENV).token);
    const tr = t.c.state(ENV).run!;
    expect(t.c.stop({ id: tr.id }, tr.token!)).toMatchObject({ ok: false, status: 409 });
    t.finish(0);
    await t.c.idle();
  });

  it('a question left too long counts as no answer; the console stopping answers it the same and stops the run at its next step', async () => {
    const s = setup({ questionMs: 20 });
    const got: string[] = [];
    s.script(async (deps) => {
      got.push(await deps.ask!(QUESTION));
      return 1;
    });
    s.c.start(startBody(), s.c.state(ENV).token);
    await until(() => got.length === 1);
    expect(got).toEqual(['']);
    const t = setup();
    const seen: boolean[] = [];
    t.script(async (deps) => {
      const a = await deps.ask!(QUESTION);
      seen.push(deps.interrupted!());
      return a === '' ? 1 : 0;
    });
    t.c.start(startBody(), t.c.state(ENV).token);
    await until(() => t.c.state(ENV).run?.question !== null);
    t.c.interrupt();
    await t.c.idle();
    expect(seen).toEqual([true]);
    expect(t.c.state(ENV).run!.exit).toBe(1);
    expect(t.c.start(startBody(), t.c.state(ENV).token)).toEqual({ ok: false, status: 409, why: 'the console is stopping' });
  });
});

describe('what the page gets', () => {
  it("the run's own lines, each redacted and cut; never a value", async () => {
    const s = setup();
    s.script(async (deps) => {
      deps.log!('════ sandbox-dev: ready to deploy?');
      deps.log!(`  shell: CLOUDFLARE_API_TOKEN=${CF_TOKEN}\n  key ${NEAR_KEY}`);
      deps.log!('x'.repeat(5_000));
      return 0;
    });
    s.c.start(startBody(), s.c.state(ENV).token);
    await until(() => s.c.state(ENV).run?.done === true);
    const page = JSON.stringify(s.c.state(ENV));
    expect(page).toContain('ready to deploy?');
    expect(page).not.toContain(CF_TOKEN);
    expect(page).not.toContain(NEAR_KEY.slice(8));
    expect(Math.max(...s.c.state(ENV).run!.lines.map((l) => l.length))).toBeLessThanOrEqual(400);
    // The run record's text gets the same lines (the recorder redacts them on write).
    expect(s.rec.logged[0]).toBe('════ sandbox-dev: ready to deploy?');
  });
});

describe('pipedRun: no step on a terminal, stdin closed', () => {
  it('a step that asks for the terminal is refused, never started', async () => {
    const r = await pipedRun({ argv: ['node', '-e', 'process.exit(0)'], env: {} }, join(tempDir(), 'x.log'), { terminal: true });
    expect(r.code).toBe(1);
    expect(judgeCommand(r, 'deploy')).toMatchObject({ ok: false, why: expect.stringContaining('Deploy refused: the deploy console runs no step on a terminal') });
  });
  it('a command runs with stdin closed: anything waiting for input gets its end at once', { retry: 0 }, async () => {
    const log = join(tempDir(), 'y.log');
    const r = await pipedRun({ argv: [process.execPath, '-e', "process.stdin.on('data',()=>{}).on('end',()=>console.log('eof', process.stdin.isTTY === true))"], env: {} }, log, { terminal: false });
    expect(r.code).toBe(0);
    expect(r.output).toContain('eof false');
    expect(readFileSync(log, 'utf8')).toContain('eof false');
  });
});

describe('nextActions: which buttons after the latest deploy', () => {
  const base = { command: 'deploy:all', env: ENV, status: 'fail', resume: 'corepack pnpm deploy:env sandbox-dev --from pages --strict' };
  it('Resume after a plain failure at a step; the checks after any deploy that ended', () => {
    expect(nextActions(base)).toEqual({ resume: 'pages', checks: true });
    expect(nextActions({ ...base, command: 'deploy:env', resume: 'corepack pnpm deploy:env sandbox-dev --from check' })).toEqual({ resume: 'check', checks: true });
    expect(nextActions({ ...base, status: 'pass', resume: null })).toEqual({ resume: null, checks: true });
  });
  it('no Resume for a strict stop (finished in the terminal), an --only or other resume, another env, a migrate, a run still going', () => {
    expect(nextActions({ ...base, stop: { worker: 'w', reason: 'r' } })).toEqual({ resume: null, checks: true });
    for (const resume of ['corepack pnpm deploy:env sandbox-dev --only pages,admin', 'corepack pnpm deploy:env sandbox-dev --strict', 'corepack pnpm deploy:env sandbox-x --from pages', 'corepack pnpm deploy:env sandbox-dev --from install', 'corepack pnpm deploy:env sandbox-dev --from pages --skip-verify-check x', null]) {
      expect(nextActions({ ...base, resume }).resume, String(resume)).toBeNull();
    }
    expect(nextActions({ ...base, command: 'deploy:migrate' })).toEqual({ resume: null, checks: false });
    expect(nextActions({ ...base, status: 'running' })).toEqual({ resume: null, checks: false });
    expect(nextActions(null)).toEqual({ resume: null, checks: false });
  });
});

// ---- the real deployAll, through the console, with stand-ins for git, wrangler and the rest ----

const HEAD = '6576104a9541ae2a3d5d6378f6b2f539d00ffcf3';
const TREE = '266ac008bdae0000000000000000000000000000';
const MANIFEST = readFileSync(manifestPath(ENV), 'utf8');
const DONE = 'Current Version ID: 0b6f2c1e-0000-4000-8000-000000000000\n';
const ONE_VERSION = '{"versions":[{"version_id":"0b6f2c1e-0000-4000-8000-000000000000","percentage":100}]}\n';
const TWO_VERSIONS = '{"versions":[{"version_id":"a","percentage":90},{"version_id":"b","percentage":10}]}\n';

function fakeGit(o: { shown?: string } = {}): GitRun {
  const ok = (stdout: string) => ({ status: 0, stdout: `${stdout}\n` });
  return (args) => {
    const k = args.join(' ');
    if (k === 'rev-parse --verify HEAD') return ok(HEAD);
    if (k === 'rev-parse --verify HEAD^{tree}') return ok(TREE);
    if (k.startsWith('status ')) return { status: 0, stdout: '' };
    if (k === 'rev-parse --verify --quiet refs/remotes/origin/develop^{commit}') return ok(HEAD);
    if (k.startsWith('tag --points-at')) return ok('');
    if (k.startsWith('tag --list')) return ok(k.includes('2026-12-17') || k.includes('2026-12-16') || k.includes('2026-12-18') ? '' : 'sandbox-dev-2026-12-11');
    if (k.startsWith('diff ')) return ok('');
    if (k.startsWith('log ')) return ok('');
    if (k.startsWith('show sandbox-dev-2026-12-11:envs/sandbox-dev.json')) return ok(o.shown ?? MANIFEST);
    throw new Error(`unexpected git ${k}`);
  };
}

/** prepare's reads: nothing waiting, every secret there. */
function prepareOutput(c: Cmd, secret: string): RunResult {
  const s = showCmd(c);
  if (s === 'corepack pnpm install --frozen-lockfile') return { code: 0, output: `Done; CLOUDFLARE_API_TOKEN=${secret}\n` };
  if (s.includes('d1 execute')) return { code: 0, output: `${JSON.stringify([{ results: [{ id: 'app_1', name: 'Acme' }], success: true }])}\n` };
  if (s.includes('migrations list')) return { code: 0, output: '✅ No migrations to apply!\n' };
  if (s.includes('usage-migrate')) return { code: 0, output: `${ENV} is up to date (12 applied)\n` };
  const names = /secret list --name (\S+) --format json$/u.exec(s);
  if (names) {
    const id = { 'hana-id-api-sandbox-dev': 'api', 'hana-id-email-issuer-sandbox-dev': 'issuer', 'hana-id-console-sandbox-dev': 'console', 'hana-id-admin-sandbox-dev': 'admin', 'hana-id-watchdog-sandbox-dev': 'watchdog' }[names[1]!];
    const all = workerSecretNames(loadEnv(ENV)).filter((x) => x.worker === id).map((x) => ({ name: x.name, type: 'secret_text' }));
    return { code: 0, output: `${JSON.stringify(all)}\n` };
  }
  if (s.includes('time-travel info')) return { code: 0, output: "⚠️ The current bookmark is '00000085-0000024c-00004c6d-00000000000000000000000000000001'\n" };
  throw new Error(`unexpected command ${s}`);
}

/** deploy:env's commands when all is well, under --strict. */
function envOutput(c: Cmd): RunResult {
  const s = c.argv.join(' ');
  if (s.includes('@hana-id/admin gen')) return { code: 0, output: `${adminFeedLine('0123')}\n` };
  if (s.includes('@hana-id/api gen')) return { code: 0, output: `${usageCaptureLine('0123')}\n` };
  if (s.includes('deployments status --json')) return { code: 0, output: ONE_VERSION };
  if (s.includes('migrations list')) return { code: 0, output: '✅ No migrations to apply!\n' };
  if (s.includes('usage-migrate')) return { code: 0, output: `${ENV} is up to date (12 applied)\n` };
  if (s.includes('--skip-head')) return { code: 0, output: `OK: every piece of ${ENV} runs 0db0232781b3\n` };
  if (s.includes('deploy-check')) return { code: 0, output: `OK: every piece of ${ENV} runs 6576104a9541 (this checkout)\n` };
  if (s.endsWith('deploy:pages:strict')) return { code: 0, output: DONE + DONE };
  if (s.endsWith('@hana-id/api run deploy --strict')) return { code: 0, output: `  schedule: * * * * *\n${DONE}` };
  if (s.endsWith(' run deploy --strict')) return { code: 0, output: DONE };
  if (/ run deploy(?::pages)?$/u.test(s)) throw new Error(`a deploy without --strict ran: ${s}`);
  return { code: 0, output: 'ok\n' };
}

/** A console on a temp folder's .secrets/, running the real deployAll. */
function realConsole(o: { override?: (shown: string) => RunResult | undefined; shown?: string } = {}) {
  const root = tempDir();
  mkdirSync(join(root, '.secrets', ENV), { recursive: true, mode: 0o700 });
  const disk = new Map<string, string>();
  const envRan: string[] = [];
  const prepRan: string[] = [];
  let t = Date.parse('2026-12-17T03:00:00Z');
  const extra: Partial<DeployAllDeps> = {
    readManifestText: () => MANIFEST,
    git: fakeGit(o.shown ? { shown: o.shown } : {}),
    readStamp: () => ({ commit: HEAD, tree: TREE, finishedAt: new Date(t - 3_600_000).toISOString(), ms: 1, skipped: [], runs: 1, oldestPassAt: new Date(t - 3_600_000).toISOString(), flaky: [], earlierFailures: [] }),
    env: { CLOUDFLARE_API_TOKEN: CF_TOKEN },
    now: () => (t += 1000),
    secretsEnvDir: () => join(root, '.secrets', ENV),
    run: async (c) => {
      prepRan.push(showCmd(c));
      return prepareOutput(c, CF_TOKEN);
    },
    writeRecord: (file, value) => disk.set(file, JSON.stringify(value)),
    readRecord: (file) => (disk.has(file) ? JSON.parse(disk.get(file)!) : undefined),
    readVerified: () => undefined,
    envDeps: {
      fetch: (async () => new Response(null, { status: 204, headers: { 'access-control-allow-headers': 'content-type, x-hana-relay-id, x-hana-relay-key' } })) as typeof fetch,
      sleep: async () => undefined,
      gitWrite: () => ({ status: 0, output: '' }),
    },
  };
  const c = deployController({
    envs: () => [ENV],
    runningElsewhere: (env) => readRuns(env, { root, tags: [] }).latest?.status === 'running',
    recorder: (command) => createRecorder(command, { root, warn: () => undefined }),
    lockDir: () => join(root, '.secrets', ENV),
    echo: () => undefined,
    extra,
    envRun: async (cmd, _log, ro) => {
      if (ro.terminal) throw new Error('a step ran on a terminal');
      const s = showCmd(cmd);
      envRan.push(s);
      return o.override?.(s) ?? envOutput(cmd);
    },
  });
  /** Starts a deploy and answers its question with the code it shows; resolves when it ended. */
  const deploy = async (): Promise<number> => {
    expect(c.start({ env: ENV, kind: 'deploy' }, c.state(ENV).token)).toMatchObject({ ok: true });
    await until(() => c.state(ENV).run?.question !== null || c.state(ENV).run?.done === true, 10_000);
    const r = c.state(ENV).run!;
    if (r.question) expect(c.answer({ id: r.id, question: r.question.id, code: r.question.code, answer: r.question.code }, r.token!)).toEqual({ ok: true });
    await c.idle();
    return c.state(ENV).run!.exit!;
  };
  return { c, root, envRan, prepRan, deploy, view: () => readRuns(ENV, { root, tags: [] }) };
}

describe('the real deployAll through the console', () => {
  it('a whole deploy: the plan on the page, the code asked there, every Worker with --strict after its read, recorded as deploy:all', { timeout: 20_000 }, async () => {
    const k = realConsole();
    expect(await k.deploy()).toBe(0);
    const lines = k.c.state(ENV).run!.lines.join('\n');
    expect(lines).toContain(`════ ${ENV}: ready to deploy?`);
    expect(lines).toContain('!!! --strict: every Worker deploy runs `wrangler deploy --strict` without a terminal');
    expect(k.envRan.filter((s) => / run deploy(?::pages:strict| --strict)$/u.test(s))).toHaveLength(10);
    expect(k.envRan.filter((s) => s.includes('deployments status'))).toHaveLength(11);
    // No secret value reaches the page: not a shell variable's, not a command's output.
    const page = JSON.stringify(k.c.state(ENV));
    expect(page).not.toContain(CF_TOKEN);
    expect(lines).toContain('CLOUDFLARE_API_TOKEN');
    const latest = k.view().latest!;
    expect(latest).toMatchObject({ command: 'deploy:all', status: 'pass', flags: ['console'] });
    expect(JSON.stringify(k.view())).not.toContain(CF_TOKEN);
    expect(existsSync(join(k.root, '.secrets', ENV, LOCK_FILE))).toBe(false);
  });

  it('a strict stop: nothing more is uploaded, and the page shows what was found and the terminal command, no Resume', { timeout: 20_000 }, async () => {
    const k = realConsole({ override: (s) => (s.endsWith('@hana-id/console run deploy --strict') ? { code: 1, output: '▲ [WARNING] The local configuration being used (generated from your local configuration file) differs from the remote configuration of your Worker set via the Cloudflare Dashboard:\n✘ [ERROR] Aborting the upload operation because of conflicts. To override and upload anyway, remove the `--strict` flag\n' } : undefined) });
    expect(await k.deploy()).toBe(1);
    const deploys = k.envRan.filter((s) => / run deploy(?::pages:strict| --strict)$/u.test(s));
    expect(deploys.at(-1)).toMatch(/@hana-id\/console run deploy --strict$/u);
    expect(k.envRan.indexOf(deploys.at(-1)!)).toBe(k.envRan.length - 1);
    const latest = k.view().latest!;
    expect(latest).toMatchObject({ status: 'fail', failedAt: 'console', resume: 'corepack pnpm deploy:env sandbox-dev --from console', stop: { worker: 'the console Worker', reason: 'it was last changed in the Cloudflare dashboard, and its settings there differ from this deploy' } });
    const html = renderRun(k.view());
    expect(html).toContain('Finish in your terminal, where wrangler asks:<div class="cmd"><code>corepack pnpm deploy:env sandbox-dev --from console</code>');
    expect(nextActions(latest).resume).toBeNull();
    // What the page's buttons read: the checks, no Resume.
    const page = consoleActions(k.c, { root: k.root }).state(ENV) as { next: unknown; elsewhere: boolean };
    expect(page.next).toEqual({ resume: null, checks: true });
    expect(page.elsewhere).toBe(false);
    expect(deployRunning(ENV, { root: k.root })).toBe(false);
  });

  it('the gradual-rollout pre-check stops the step before its upload', { timeout: 20_000 }, async () => {
    const k = realConsole({ override: (s) => (s.includes('--dir apps/admin exec wrangler deployments status') ? { code: 0, output: TWO_VERSIONS } : undefined) });
    expect(await k.deploy()).toBe(1);
    expect(k.envRan.some((s) => s.includes('@hana-id/admin run deploy'))).toBe(false);
    expect(k.envRan.at(-1)).toContain('--dir apps/admin exec wrangler deployments status');
    expect(k.view().latest).toMatchObject({ failedAt: 'admin', resume: 'corepack pnpm deploy:env sandbox-dev --from admin', stop: { reason: expect.stringContaining('a gradual rollout is in progress: 2 versions share its traffic (90%, 10%)') } });
  });

  it('the custom-domain check stops it before the question: nothing asked, nothing changed, the terminal command shown', { timeout: 20_000 }, async () => {
    const raw = JSON.parse(MANIFEST) as { console: Record<string, unknown> };
    const k = realConsole({ shown: JSON.stringify({ ...raw, console: { ...raw.console, authOrigin: 'https://old-auth.tingtc.workers.dev' } }) });
    expect(await k.deploy()).toBe(1);
    expect(k.envRan).toEqual([]);
    const lines = k.c.state(ENV).run!.lines.join('\n');
    expect(lines).toContain("REFUSED: a Worker's web address or name changed since sandbox-dev-2026-12-11 (https://old-auth.tingtc.workers.dev → https://hana-id-console-auth-sandbox-dev.tingtc.workers.dev, console.authOrigin)");
    expect(lines).toContain('deploy from your terminal, where wrangler asks: corepack pnpm deploy:all sandbox-dev');
    expect(k.view().latest).toMatchObject({ status: 'refused' });
  });
});
