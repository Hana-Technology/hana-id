// `pnpm verify:mini` (scripts/verify-mini.mjs, scripts/release-check-runner.mjs): the full check before a deploy, run on
// the Mac mini. Each way its record must be refused; that a failed, stopped, partial or lost run leaves none on either
// machine; that a dropped connection neither loses a finished pass nor makes one up; and what crosses between the two
// machines. The Mini is a stand-in (fake-mini.ts): an `ssh` that runs the real runner here, in a folder of the test's.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { repoRoot } from '@hana-id/env';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  DEAD_ANYWAY_MS, DEAD_MS, EXIT, KEEP_RUNS_MS, LOCK_FILE, REPO_DIR, RESULT_KIND, RESULT_VERSION, WAITING_FILE,
  CHECK_DIR, follow, listFiles, logDirOf, missingBrowsers, missingTools, pruneRuns, quietSkips, readState, runAlive, runCheck, takeLock, useCargoFolder, verifyEnv, writeState, type RunState,
} from '../release-check-runner.mjs';
import { CLOCK_SKEW_MS, HOST_FILE, PICK_UP_MS, SSH_OPTIONS, acceptResult, evidencePath, main, miniHost, parseArgs, plain, readPending, remoteCommand, sendCommand, shower, sshEnv } from '../verify-mini.mjs';
import { STAMP_FOLDER, newParts, readStamp, stampProblem, writeParts } from '../verify-stamp.mjs';
import { type FakeMini, checkedRepo, cloneRecords, fakeMini, git } from './fake-mini.ts';
import { withoutGitRepoEnv } from './git-env.ts';
import { testTempDir } from './temp.ts';

const COMMIT = 'a'.repeat(40);
const TREE = 'b'.repeat(40);
const RUN = `${COMMIT.slice(0, 12)}-${'0'.repeat(16)}`;
const T0 = Date.parse('2026-12-22T06:00:00.000Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const sent = { runId: RUN, commit: COMMIT, tree: TREE, sentAt: T0, now: T0 + 30 * 60_000 };
const record = (over: Record<string, unknown> = {}) => ({ kind: 'verify --full', commit: COMMIT, tree: TREE, finishedAt: at(25), ms: 1_200_000, skipped: [], runs: 1, oldestPassAt: at(5), flaky: [], earlierFailures: [], ...over });
const result = (over: Record<string, unknown> = {}, rec: Record<string, unknown> = {}) => ({ kind: RESULT_KIND, version: RESULT_VERSION, runId: RUN, commit: COMMIT, tree: TREE, phase: 'done', outcome: 'passed', exitCode: 0, quietSkips: [], record: record(rec), ...over });

describe('verify:mini: which record is accepted', () => {
  it('a full pass of what was sent: its fields, and no others', () => {
    const r = acceptResult(result({ pid: 1 }, { flaky: ['unit: a > b'] }), sent);
    expect(r).toEqual({ record: { commit: COMMIT, tree: TREE, finishedAt: at(25), ms: 1_200_000, skipped: [], runs: 1, oldestPassAt: at(5), flaky: ['unit: a > b'], earlierFailures: [] } });
  });

  const long = 'x'.repeat(1001);
  const refused: [string, unknown, RegExp][] = [
    ['nothing', null, /format/u],
    ['a list', [], /format/u],
    ['another kind', result({ kind: 'verify --full' }), /format/u],
    ['another version of the format', result({ version: 2 }), /format/u],
    ["another run's account", result({ runId: `${COMMIT.slice(0, 12)}-${'1'.repeat(16)}` }), /another run/u],
    ['another commit', result({ commit: 'c'.repeat(40) }), /another commit or tree/u],
    ['another tree', result({ tree: 'c'.repeat(40) }), /another commit or tree/u],
    ['a run that is not over', result({ phase: 'running' }), /did not pass/u],
    ['a failed run with a record', result({ outcome: 'failed' }), /did not pass/u],
    ['a stopped run with a record', result({ outcome: 'stopped' }), /did not pass/u],
    ['an exit code that is not 0', result({ exitCode: 1 }), /did not pass/u],
    ['no exit code', result({ exitCode: null }), /did not pass/u],
    ['no word on skipped work', result({ quietSkips: undefined }), /does not say/u],
    ['a step that skipped its work', result({ quietSkips: ['SKIP reviewed NEAR rebuild'] }), /without doing its work: SKIP reviewed/u],
    ['no record', result({ record: null }), /no full-pass record/u],
    ['the record of a routine pass', result({}, { kind: 'verify routine pass' }), /no full-pass record/u],
    ['a field it does not know', result({}, { partial: true }), /does not know \(partial\)/u],
    ['a record of another commit', result({}, { commit: 'c'.repeat(40) }), /record is for another commit/u],
    ['a record of another tree', result({}, { tree: 'c'.repeat(40) }), /record is for another tree/u],
    ['no duration', result({}, { ms: null }), /not in the format verify writes/u],
    ['a flaky list that is not text', result({}, { flaky: [1] }), /not in the format/u],
    ['an endless line', result({}, { flaky: [long] }), /not in the format/u],
    ['an endless list', result({}, { earlierFailures: Array.from({ length: 501 }, () => 'x') }), /not in the format/u],
    ['no list of skipped steps', result({}, { skipped: undefined }), /not in the format/u],
    ['a skipped step', result({}, { skipped: ['EVM delegate: no forge'] }), /skipped a step: EVM delegate/u],
    ['a pass put together with --resume', result({}, { runs: 2 }), /more than one run/u],
    ['no number of runs', result({}, { runs: undefined }), /more than one run/u],
    ['no start time', result({}, { oldestPassAt: undefined }), /no usable times/u],
    ['a time in another form', result({}, { finishedAt: 'Tue 22 Dec 2026' }), /no usable times/u],
    ['an end before its start', result({}, { finishedAt: at(4) }), /no usable times/u],
    ['a part from before the commit was sent', result({}, { oldestPassAt: at(-6) }), /older than the run/u],
    ['an end in the future', result({}, { finishedAt: at(36) }), /from the future/u],
  ];
  it.each(refused)('refuses %s', (_what, given, why) => {
    const r = acceptResult(given, sent);
    expect('refused' in r ? r.refused : 'accepted').toMatch(why);
  });

  it('the clocks may differ by five minutes, no more', () => {
    expect('record' in acceptResult(result({}, { oldestPassAt: new Date(T0 - CLOCK_SKEW_MS).toISOString() }), sent)).toBe(true);
    expect('record' in acceptResult(result({}, { finishedAt: new Date(sent.now + CLOCK_SKEW_MS).toISOString() }), sent)).toBe(true);
  });

  it('a pass collected after deploy:env would no longer take it is refused', () => {
    const r = acceptResult(result(), { ...sent, now: T0 + 8 * 24 * 60 * 60_000 });
    expect('refused' in r && r.refused).toMatch(/older than 7 days/u);
  });

  it('text in the record is one plain line: no control characters and no line of its own in the deploy plan', () => {
    const r = acceptResult(result({}, { flaky: ['a\u001b[2K\rb\n  verify:   all good\u202e'] }), sent);
    expect('record' in r && r.record.flaky).toEqual(['a[2Kb verify: all good']);
  });
});

describe('verify:mini: what it sends and shows', () => {
  it('the arguments', () => {
    expect(parseArgs([])).toEqual({ commit: 'HEAD', wait: 60, stop: false, help: false });
    expect(parseArgs(['abc', '--wait', '5'])).toMatchObject({ commit: 'abc', wait: 5 });
    for (const bad of [['--wait'], ['--wait', 'x'], ['a', 'b'], ['--resume'], ['--no-lock']]) expect(() => parseArgs(bad), bad.join(' ')).toThrow();
  });

  it('where the Mini is comes from the environment or a file outside git, never an ssh option', () => {
    const none = () => {
      throw new Error('ENOENT');
    };
    expect(miniHost({ env: { HANA_MINI_SSH: 'mini' }, read: none })).toBe('mini');
    expect(miniHost({ env: {}, home: '/h', read: (p) => (p === join('/h', HOST_FILE) ? 'user@mini.local\n' : none()) })).toBe('user@mini.local');
    expect(() => miniHost({ env: {}, read: none })).toThrow(/isn't set/u);
    for (const bad of ['-oProxyCommand=touch x', 'a b', 'a\nb', 'a;b', '$(x)', 'user@-x', 'ssh://a']) expect(() => miniHost({ env: { HANA_MINI_SSH: bad } }), bad).toThrow(/one ssh name/u);
  });

  it('nothing in the public repository says where the Mini is', () => {
    for (const f of ['verify-mini.mjs', 'release-check-runner.mjs']) {
      const text = readFileSync(join(repoRoot, 'scripts', f), 'utf8');
      expect(text, f).not.toMatch(/\/Users\/[a-z]|\b\d{1,3}(?:\.\d{1,3}){3}\b|\.local\b|ssh [a-z]+-mini\b/u);
    }
  });

  it('ssh gets no secret of this shell, asks nothing, forwards nothing', () => {
    expect(sshEnv({ HOME: '/h', PATH: '/p', DATABASE_URL: 'x', CLOUDFLARE_API_TOKEN: 'x', LANG: 'C' })).toEqual({ HOME: '/h', PATH: '/p' });
    for (const o of ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ForwardAgent=no', 'ClearAllForwardings=yes', 'PermitLocalCommand=no']) expect(SSH_OPTIONS).toContain(o);
  });

  it('commands for the Mini are made of run ids, words and numbers only', () => {
    expect(remoteCommand(RUN, ['follow', '12'])).toContain(`hana-release-check/${RUN}/runner.mjs`);
    for (const bad of [['x; rm'], ["'"], ['$(a)'], ['A'], ['']]) expect(() => remoteCommand(RUN, bad)).toThrow();
    for (const id of ['..', `${RUN}/x`, "a'b", '']) expect(() => remoteCommand(id, ['stop']), id).toThrow();
    expect(() => sendCommand('../x', '0'.repeat(64))).toThrow();
    expect(() => sendCommand(RUN, '"; x')).toThrow();
  });

  it("no name of the Mini's leads out of the evidence folder", () => {
    expect(evidencePath('e2e.log.evidence/001-a test-trace.zip', 0)).toBe(join('e2e.log.evidence', '001-a_test-trace.zip'));
    expect(evidencePath('../../.zshrc', 0)).toBe(join('_', '_', '_zshrc'));
    expect(evidencePath('/etc/passwd', 0)).toBe(join('etc', 'passwd'));
    for (const n of [undefined, '', '/', 'a/b/c/d/e/f/g']) expect(evidencePath(n, 7)).toMatch(/^(?:file-7|undefined)$/u);
  });

  it("shows whole lines, plain, across chunks that split a character; verify's closing lines say whose they are", () => {
    const seen: string[] = [];
    const s = shower((l) => seen.push(l));
    const text = Buffer.from('  ✓ one\n\u001b[2Jtwo\r\nverify: full pass recorded for deploy:env: /x\nverify: `--full --resume` runs the rest\nlast');
    for (let i = 0; i < text.length; i += 3) s.data(text.subarray(i, i + 3));
    s.end();
    expect(seen).toEqual(['  ✓ one', '[2Jtwo', '(on the Mac mini) verify: full pass recorded for deploy:env: /x', '(on the Mac mini) verify: `--full --resume` runs the rest', 'last']);
    expect(plain('a\u009b1mb\u0000')).toBe('a1mb');
  });

  it('a run sent for this commit is found again for a day, another is not', () => {
    const path = join(testTempDir('pending-'), 'p.json');
    const o = { commit: COMMIT, tree: TREE, now: T0 + 1000 };
    const run = { runId: RUN, commit: COMMIT, tree: TREE, sentAt: T0 };
    expect(readPending(path, o)).toBeNull();
    writeFileSync(path, JSON.stringify(run));
    expect(readPending(path, o)).toEqual(run);
    expect(readPending(path, { ...o, tree: COMMIT })).toBeNull();
    expect(readPending(path, { ...o, now: T0 + PICK_UP_MS })).toBeNull();
    expect(readPending(path, { ...o, now: T0 - 1 })).toBeNull();
    writeFileSync(path, JSON.stringify({ ...run, runId: '../../x' }));
    expect(readPending(path, o)).toBeNull();
    writeFileSync(path, '{');
    expect(readPending(path, o)).toBeNull();
  });
});

// The rest runs processes (git, node, sh): seconds on an idle machine, more under a full check's load.
const SLOW = 60_000;
withoutGitRepoEnv();
let template = '';
beforeAll(() => {
  template = checkedRepo();
}, SLOW);

const until = async (what: () => unknown, ms = 30_000) => {
  for (const end = Date.now() + ms; !what(); ) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((r) => setTimeout(r, 25));
  }
};

const minis: FakeMini[] = [];
afterEach(async () => {
  for (const m of minis.splice(0)) {
    m.free();
    for (const r of m.runs()) {
      if (!r.state || r.state.phase === 'done' || r.state.pid === process.pid) continue;
      try {
        process.kill(r.state.pid, 'SIGTERM');
      } catch {
        // ended by itself
      }
    }
  }
});
const mini = (): FakeMini => {
  const m = fakeMini(template);
  minis.push(m);
  return m;
};

/** The command on the fake laptop: its exit code, what it printed, and the record there. */
async function run(m: FakeMini, argv: string[] = [], deps: { now?: () => number; giveUpMs?: number; env?: NodeJS.ProcessEnv } = {}) {
  const said: string[] = [];
  const code = await main(argv, { cwd: m.laptop, env: { ...process.env, HANA_MINI_SSH: 'mini', ...deps.env }, home: m.laptopHome, log: (l) => said.push(l), ssh: m.ssh, retryMs: 20, giveUpMs: deps.giveUpMs ?? 20_000, tmp: m.base, ...(deps.now ? { now: deps.now } : {}) });
  return { code, said: said.join('\n'), ...laptop(m) };
}
function laptop(m: FakeMini) {
  const dir = join(m.laptop, '.git', STAMP_FOLDER);
  const files = existsSync(dir) ? readdirSync(dir).sort() : [];
  const tree = git(m.laptop, 'rev-parse', 'HEAD^{tree}');
  return { files, records: files.filter((f) => f.startsWith('full-')), stamp: readStamp(dir, tree), dir, tree, commit: git(m.laptop, 'rev-parse', 'HEAD') };
}

describe('verify:mini: a whole run', { timeout: SLOW }, () => {
  it('a pass comes back as a record deploy:env takes; the same step lines are shown; nothing is left behind', async () => {
    const m = mini();
    const r = await run(m);
    expect(r.said).toContain('  pass   gitleaks (history, rule self-test) (1.0s)');
    expect(r.said).toContain('(on the Mac mini) verify: full pass recorded');
    expect(r.said).toMatch(/FULL PASS on the Mac mini, recorded for deploy:env on this laptop/u);
    expect(r.code).toBe(0);
    expect(r.files).toEqual([`full-${r.tree}.json`]);
    expect(r.stamp).toMatchObject({ commit: r.commit, tree: r.tree, runs: 1, skipped: [], flaky: [], earlierFailures: [] });
    expect(stampProblem(r.stamp, { tree: r.tree, now: Date.now() })).toBeNull();
    expect(JSON.parse(readFileSync(join(r.dir, r.files[0]!), 'utf8'))).toMatchObject({ ranOn: 'the Mac mini' });
    expect(m.runs()).toEqual([]);
    expect(cloneRecords(m)).toEqual([]);
    expect(git(join(m.home, REPO_DIR), 'for-each-ref')).toBe('');
    expect(existsSync(join(m.home, WAITING_FILE))).toBe(false);
  });

  it('runs exactly `--full` on the commit named, not on what is checked out or uncommitted here', async () => {
    const m = mini();
    const first = git(m.laptop, 'rev-parse', 'HEAD');
    writeFileSync(join(m.laptop, 'later.txt'), 'x');
    git(m.laptop, 'add', '.');
    git(m.laptop, 'commit', '-q', '-m', 'two');
    writeFileSync(join(m.laptop, 'uncommitted.txt'), 'x');
    const r = await run(m, [first.slice(0, 10)]);
    expect(r.code).toBe(0);
    expect(r.records).toEqual([`full-${git(m.laptop, 'rev-parse', `${first}^{tree}`)}.json`]);
    expect(git(join(m.home, REPO_DIR), 'rev-parse', 'HEAD')).toBe(first);
    expect(readdirSync(join(m.home, REPO_DIR))).not.toContain('uncommitted.txt');
    expect(JSON.parse(readFileSync(join(m.home, 'verify-args.json'), 'utf8'))).toEqual(['--full']);
  });

  it("no secret of the laptop's shell reaches ssh, and verify there runs in a small, fixed environment", async () => {
    const m = mini();
    const r = await run(m, [], { env: { DATABASE_URL: 'a-secret-value' } });
    expect(r.code).toBe(0);
    expect(readFileSync(join(m.base, 'ssh-env'), 'utf8')).not.toContain('a-secret-value');
    const seen = JSON.parse(readFileSync(join(m.home, 'verify-env.json'), 'utf8')) as Record<string, string>;
    expect(seen).not.toHaveProperty('LEFT_OVER');
    expect(seen).toMatchObject({ REQUIRE_SODAX_SDK: '1', HOME: m.home });
    expect(verifyEnv('/h', { PATH: '/p', HANA_TEST_WORKERS: '9', CI: 'true' })).toEqual({ PATH: '/p', HOME: '/h', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', SODAX_SDK_DIR: '/h/src/hana-id-sample-partner', REQUIRE_SODAX_SDK: '1' });
  });

  it('the checkout there is clean: ignored files of an earlier run are gone, installed packages stay', async () => {
    const m = mini();
    expect((await run(m)).code).toBe(0);
    const repo = join(m.home, REPO_DIR);
    for (const d of ['dist', 'node_modules', 'target']) mkdirSync(join(repo, d));
    writeFileSync(join(repo, 'dist', 'old.js'), 'x');
    writeFileSync(join(repo, 'left.txt'), 'x');
    expect((await run(m)).code).toBe(0);
    expect(readdirSync(repo).filter((f) => !f.startsWith('.git')).sort()).toEqual(['node_modules', 'scripts', 'target']);
    // Builds made for another cargo folder: cargo would take them as they are.
    expect((await run(m, [], { env: { CARGO_HOME: '/another/cargo' } })).code).toBe(0);
    expect(readdirSync(repo).filter((f) => !f.startsWith('.git')).sort()).toEqual(['node_modules', 'scripts']);
  });

  it("the tests that passed only on a retry, and this laptop's own earlier never-retried failure, are in the record", async () => {
    const m = mini();
    m.mode('flaky');
    const { dir, tree, commit } = laptop(m);
    const parts = newParts({ tree, commit, checkout: '/x', tools: 't', settings: 's' });
    parts.failures.push(
      { step: 'e2e', title: 'Playwright (firefox)', run: 'r', tests: ['race.spec.ts › one'], log: null, evidence: null, refuses: 'a never-retried test failed' },
      { step: 'unit', title: 'unit tests', run: 'r', tests: ['b'], log: null, evidence: null, refuses: null },
    );
    writeParts(dir, parts);
    const r = await run(m);
    expect(r.code).toBe(0);
    expect(r.stamp).toMatchObject({ flaky: ['unit tests: a.test.ts > one'], earlierFailures: ['on this laptop: Playwright (firefox): race.spec.ts › one'] });
    expect(r.said).toContain('1 test(s) passed only on a retry');
  });

  it("the Mini's output can't act on this terminal", async () => {
    const m = mini();
    m.mode('escape');
    const r = await run(m);
    expect(r.said).toContain('  pass   [2J]0;titlegitleaks');
    expect(r.said).not.toMatch(/[\u0007\u001b]/u);
  });
});

describe('verify:mini: a run that leaves no record', { timeout: SLOW }, () => {
  const nothing = (m: FakeMini, r: Awaited<ReturnType<typeof run>>) => {
    expect(r.files.filter((f) => !f.startsWith('mini-run-'))).toEqual([]);
    expect(cloneRecords(m)).toEqual([]);
  };

  it('a failed check: every failure is shown, and its logs and traces copied here, byte for byte', async () => {
    const m = mini();
    m.mode('fail');
    const r = await run(m);
    expect(r.code).toBe(1);
    nothing(m, r);
    expect(r.files).toEqual([]);
    expect(r.said).toContain('  FAIL   Playwright (firefox) (1.0s)');
    // The steps still running at the first failure go on, and may fail too; verify's own list of all of them comes through.
    expect(r.said).toContain('  FAIL   Playwright (webkit) (2.0s)');
    expect(r.said).toMatch(/\nFAILED: 2 steps\n {2}FAIL {3}Playwright \(firefox\)\n {11}a\.spec\.ts > one\n.*\n {2}FAIL {3}Playwright \(webkit\)\n {11}b\.spec\.ts > two\n/u);
    expect(r.said).toContain('FAILED on the Mac mini');
    const dir = /copied from the Mac mini [^:]*: (\S+)/u.exec(r.said)![1]!;
    expect(listFiles(dir).map((f) => f.name)).toEqual(['e2e-firefox.log', join('e2e-firefox.log.evidence', '001-a_test-trace.zip'), 'e2e-webkit.log', 'reviewed-near.log']);
    expect([...readFileSync(join(dir, 'e2e-firefox.log.evidence', '001-a_test-trace.zip'))]).toEqual([0, 255, 10, 13, 128]);
    expect(statSync(join(dir, 'e2e-firefox.log')).mode & 0o077).toBe(0);
    expect(m.runs()).toEqual([]);
  });

  it.each([
    ['fail-with-record', 1, /FAILED on the Mac mini/u],
    ['no-record', 1, /recorded no full pass/u],
    ['old-record', 1, /not this run's/u],
    ['skipped', 3, /NOT ACCEPTED: the check there skipped a step: EVM delegate/u],
    ['resumed', 3, /NOT ACCEPTED: the record is put together from more than one run/u],
    ['quiet', 3, /NOT ACCEPTED: a step passed without doing its work: SKIP reviewed NEAR/u],
  ])('%s', async (mode, code, why) => {
    const m = mini();
    m.mode(mode);
    const r = await run(m);
    expect(r.said).toMatch(why);
    expect(r.code).toBe(code);
    nothing(m, r);
    expect(r.files).toEqual([]);
  });

  it('a pass left in the clone by an earlier run is not taken for a failed one', async () => {
    const m = mini();
    expect((await run(m)).code).toBe(0);
    const { tree, commit } = laptop(m);
    const now = new Date().toISOString();
    const records = join(m.home, REPO_DIR, '.git', 'hana-verify');
    writeFileSync(join(records, `full-${tree}.json`), JSON.stringify(record({ commit, tree, finishedAt: now, oldestPassAt: now })));
    m.mode('no-record');
    const r = await run(m);
    expect(r.code).toBe(1);
    expect(cloneRecords(m)).toEqual([]);
  });

  it('a pass older than the run it is offered for (a wrong clock) is refused', async () => {
    const m = mini();
    const r = await run(m, [], { now: () => Date.now() + 60 * 60_000 });
    expect(r.code).toBe(3);
    expect(r.said).toMatch(/older than the run/u);
    expect(r.files).toEqual([]);
  });

  it.each(['hang', 'hang-then-pass'])('--stop ends the run, even one that passes as it is stopped (%s)', async (mode) => {
    const m = mini();
    m.mode(mode);
    const going = run(m);
    await until(() => existsSync(join(m.home, 'verify-hangs')));
    const stop = await run(m, ['--stop']);
    // The watching command may have collected it first.
    expect(stop.said).toMatch(/is stopped; nothing is recorded|is over already/u);
    expect(stop.code).toBe(0);
    const r = await going;
    expect(r.code).not.toBe(0);
    expect(laptop(m).files).toEqual([]);
    expect(cloneRecords(m)).toEqual([]);
    expect(m.runs()).toEqual([]);
    // The machine is free again.
    await until(() => !existsSync(join(m.home, `${LOCK_FILE}.held`)));
    expect((await run(m, ['--stop'])).said).toMatch(/no run of .* to stop/u);
  });

  it('--stop after the run passed says so, and the pass can still be collected', async () => {
    const m = mini();
    m.flag('gone-at-follow');
    expect((await run(m, [], { giveUpMs: 0 })).code).toBe(5);
    await until(() => m.runs()[0]?.state?.phase === 'done');
    m.flag('down', false);
    const stop = await run(m, ['--stop']);
    expect(stop.said).toMatch(/had passed already/u);
    expect([stop.code, stop.records]).toEqual([1, []]);
    expect((await run(m)).records).toHaveLength(1);
  });

  it('--stop of a run that was collected meanwhile', async () => {
    const m = mini();
    m.flag('gone-at-follow');
    await run(m, [], { giveUpMs: 0 });
    m.flag('down', false);
    await until(() => m.runs()[0]?.state?.phase === 'done');
    rmSync(m.runs()[0]!.dir, { recursive: true });
    const stop = await run(m, ['--stop']);
    expect(stop.said).toMatch(/is over already/u);
    expect([stop.code, stop.files]).toEqual([0, []]);
  });

  it('a run whose process is killed is said to have died, and frees the machine', async () => {
    const m = mini();
    m.mode('hang');
    const going = run(m);
    await until(() => existsSync(join(m.home, 'verify-hangs')));
    const [r0] = m.runs();
    process.kill(r0!.state!.pid, 'SIGKILL');
    await until(() => !existsSync(join(m.home, `${LOCK_FILE}.held`)));
    const old = new Date(Date.now() - DEAD_MS - 1000);
    utimesSync(join(r0!.dir, 'alive'), old, old);
    const r = await going;
    expect(r.said).toMatch(/died before it ended/u);
    expect(r.code).toBe(3);
    expect(r.files).toEqual([]);
  });
});

describe('verify:mini: the connection', { timeout: SLOW }, () => {
  it("can't be reached: says so, offers the laptop run, runs nothing", async () => {
    const m = mini();
    m.flag('down');
    const r = await run(m);
    expect(r.code).toBe(5);
    expect(r.said).toMatch(/CAN'T BE REACHED \(ssh: connect to host mini port 22: Operation timed out\)/u);
    expect(r.said).toContain('corepack pnpm verify --full');
    expect(r.files).toEqual([]);
    expect(m.commands()).toEqual([]);
  });

  it('no address set: wrong use, not a laptop run', async () => {
    const m = mini();
    const r = await run(m, [], { env: { HANA_MINI_SSH: '' } });
    expect([r.code, r.files]).toEqual([2, []]);
    expect((await run(m, ['no-such-commit'])).code).toBe(2);
  });

  it('a missing tool is named before anything runs', async () => {
    const m = mini();
    writeFileSync(join(m.home, 'no-cargo-audit'), '');
    const r = await run(m);
    expect(r.said).toMatch(/lacks what the full check needs: cargo-audit\. Nothing was checked/u);
    expect(r.code).toBe(1);
    expect(r.files).toEqual([]);
    expect(existsSync(join(m.home, 'verify-args.json'))).toBe(false);
    expect(missingTools({ env: { PATH: '/nonexistent' } })).toEqual(['pnpm', 'lockf', 'git', 'gitleaks', 'cargo', 'cargo-near', 'cargo-audit', 'forge', 'anvil', 'cast']);
  });

  it('a browser that does not start is named before the check runs, and WebKit says what it needs', async () => {
    const m = mini();
    // Stands in for require('@playwright/test'): what each browser's launch does, and what was started and closed.
    const playwright = (bad: string) =>
      writeFileSync(join(m.home, 'playwright.cjs'), `const { appendFileSync } = require('node:fs');
const launch = (n) => async () => { if (n === '${bad}') throw new Error('browserType.launch: Timeout 60000ms exceeded.\\nCall log: x'); return { close: async () => appendFileSync(process.env.HOME + '/closed', n + ' ') }; };
const M = require('node:module'), load = M._load;
M._load = (id, ...a) => (id === '@playwright/test' ? Object.fromEntries(['chromium', 'firefox', 'webkit'].map((n) => [n, { launch: launch(n) }])) : load(id, ...a));
`);
    playwright('webkit');
    const r = await run(m);
    expect(r.said).toMatch(/COULD NOT RUN on the Mac mini: a browser does not start there: webkit: browserType\.launch: Timeout 60000ms exceeded\.\. WebKit needs someone logged in on the Mac mini's own screen/u);
    expect([r.code, r.files]).toEqual([1, []]);
    expect(existsSync(join(m.home, 'verify-args.json'))).toBe(false);
    playwright('firefox');
    const f = await run(m);
    expect(f.said).toContain('does not start there: firefox: ');
    expect(f.said).not.toContain('logged in');
    writeFileSync(join(m.home, 'closed'), '');
    playwright('none');
    expect((await run(m)).code).toBe(0);
    expect(readFileSync(join(m.home, 'closed'), 'utf8')).toBe('chromium firefox webkit ');
  });

  it('drops while it runs: connects again and shows every line once', async () => {
    const m = mini();
    m.mode('slow');
    m.flag('drop-follow');
    const r = await run(m);
    expect(r.code).toBe(0);
    expect(r.said).toContain('dropped');
    expect(r.said.match(/step \d+ ✓/gu)).toEqual(Array.from({ length: 20 }, (_, i) => `step ${i} ✓`));
  });

  it('drops as the run starts, and while the result is read: one run, one record', async () => {
    const m = mini();
    m.flag('drop-start');
    m.flag('half-result');
    const r = await run(m);
    expect(r.code).toBe(0);
    expect(r.records).toHaveLength(1);
    expect(m.commands().filter((c) => c.includes(' repo'))).toHaveLength(1);
  });

  it('a start asked twice is one run', async () => {
    const m = mini();
    m.hold();
    const going = run(m);
    await until(() => m.runs()[0]?.state?.phase === 'waiting');
    const [r0] = m.runs();
    const start = m.commands().find((c) => c.includes(' start '))!;
    const again = spawnSync(m.ssh, ['mini', start], { encoding: 'utf8' });
    expect(again.status).toBe(0);
    await new Promise((r) => setTimeout(r, 1_000));
    expect(m.runs()[0]!.state!.pid).toBe(r0!.state!.pid);
    m.free();
    expect((await going).code).toBe(0);
  });

  it('is gone for good: no record; the same command then picks up the pass that finished meanwhile', async () => {
    const m = mini();
    m.flag('gone-at-follow');
    const lost = await run(m, [], { giveUpMs: 0 });
    expect(lost.code).toBe(5);
    expect(lost.said).toMatch(/Run the same command again to pick it up/u);
    expect(lost.records).toEqual([]);
    await until(() => m.runs()[0]?.state?.phase === 'done');
    // Still gone: said again, and the run is not forgotten.
    expect((await run(m)).code).toBe(5);
    m.flag('down', false);
    const again = await run(m);
    expect(again.said).toContain('picking up the run');
    expect(again.said).toContain('  pass   gitleaks (history, rule self-test) (1.0s)');
    expect(again.code).toBe(0);
    expect(laptop(m).records).toHaveLength(1);
    expect(m.commands().filter((c) => c.includes(' start '))).toHaveLength(1);
  });
});

describe('verify:mini: a busy Mini', { timeout: SLOW }, () => {
  it('is not "unreachable": exit 75, nothing run, nothing recorded, the marker taken away', async () => {
    const m = mini();
    m.hold();
    const r = await run(m, ['--wait', '0']);
    expect(r.code).toBe(75);
    expect(r.said).toMatch(/STAYED BUSY/u);
    expect(r.said).not.toMatch(/CAN'T BE REACHED/u);
    expect(r.files).toEqual([]);
    expect(existsSync(join(m.home, 'verify-args.json'))).toBe(false);
    expect(existsSync(join(m.home, WAITING_FILE))).toBe(false);
  });

  it('waits for the running job, keeping its marker fresh, and never touches that job', async () => {
    const m = mini();
    m.hold();
    const going = run(m);
    const marker = join(m.home, WAITING_FILE);
    await until(() => existsSync(marker));
    const first = statSync(marker).mtimeMs;
    await until(() => statSync(marker).mtimeMs > first);
    expect(m.runs()[0]!.state!.phase).toBe('waiting');
    expect(existsSync(join(m.home, `${LOCK_FILE}.held`))).toBe(true);
    m.free();
    const r = await going;
    expect(r.said).toMatch(/busy with another check, which is left to finish; this one is next/u);
    expect(r.code).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });

  it('--stop while it waits', async () => {
    const m = mini();
    m.hold();
    const going = run(m);
    await until(() => m.runs()[0]?.state?.phase === 'waiting');
    expect((await run(m, ['--stop'])).code).toBe(0);
    expect((await going).code).not.toBe(0);
    expect(laptop(m).files).toEqual([]);
    // The job that has the machine keeps it, and nobody holds back for the stopped run.
    expect(existsSync(join(m.home, `${LOCK_FILE}.held`))).toBe(true);
    expect(existsSync(join(m.home, WAITING_FILE))).toBe(false);
  });

  // macOS's own lockf, which every job on the Mini uses.
  it.runIf(existsSync('/usr/bin/lockf'))('with the real lockf: waits for a holder, holds, and lets go', async () => {
    const home = testTempDir('lock-');
    const env = { ...process.env, PATH: `/usr/bin:/bin:${process.env.PATH ?? ''}` };
    const tryLock = () => spawnSync('/usr/bin/lockf', ['-k', '-s', '-t', '0', join(home, LOCK_FILE), '/usr/bin/true']).status;
    const other = spawn('/usr/bin/lockf', ['-k', join(home, LOCK_FILE), '/bin/sh', '-c', 'exec cat'], { stdio: ['pipe', 'ignore', 'ignore'] });
    await until(() => existsSync(join(home, LOCK_FILE)) && tryLock() === 75);
    const o = { home, dir: home, lockTry: 1, say: () => {}, env };
    expect(await takeLock({ ...o, waitMs: 0 })).toMatchObject({ gaveUp: expect.stringContaining('busy') as string });
    const got = takeLock({ ...o, waitMs: 30_000 });
    other.stdin!.end();
    const lock = await got;
    expect(tryLock()).toBe(75);
    // Free as soon as the release is done, not some time after.
    await lock.release!();
    expect(tryLock()).toBe(0);
  });
});

describe('release-check-runner: its parts', { timeout: SLOW }, () => {
  const state = (over: Partial<RunState> = {}): RunState => ({
    kind: RESULT_KIND, version: RESULT_VERSION, runId: RUN, commit: COMMIT, tree: TREE, pid: process.pid, phase: 'running', outcome: null, exitCode: null, message: null,
    queuedAt: new Date().toISOString(), gotLockAt: null, verifyStartedAt: null, verifyEndedAt: null, endedAt: null, quietSkips: [], record: null, ...over,
  });

  it('a run over its time limit is stopped and leaves no pass', async () => {
    const m = mini();
    m.mode('hang-then-pass');
    const { commit, tree } = laptop(m);
    const repo = join(m.home, REPO_DIR);
    mkdirSync(dirname(repo), { recursive: true });
    git(m.base, 'clone', '-q', m.laptop, repo);
    const dir = join(m.home, 'hana-release-check', RUN);
    mkdirSync(dir, { recursive: true });
    const s = await runCheck({ dir, home: m.home, commit, tree, waitMs: 0, cargoFolder: '/laptop/.cargo', env: m.env, limitMs: 1_500 });
    expect(s).toMatchObject({ phase: 'done', outcome: 'stopped', record: null });
    expect(s.message).toMatch(/ran longer than/u);
    expect(readState(dir)).toEqual(s);
    expect(cloneRecords(m)).toEqual([]);
    // Another tree than the commit's: not checked at all.
    const other = await runCheck({ dir, home: m.home, commit, tree: TREE, waitMs: 0, cargoFolder: '/laptop/.cargo', env: m.env });
    expect(other).toMatchObject({ outcome: 'error', record: null, message: 'the checkout is not the commit and tree that were sent' });
  });

  it("contract builds in the clone, and only those, name the laptop's cargo folder", async () => {
    const home = testTempDir('cargo-');
    useCargoFolder(home, '/laptop/.cargo', {});
    const dir = join(home, CHECK_DIR);
    expect(readFileSync(join(dir, '.cargo', 'config.toml'), 'utf8')).toBe(`[build]\nrustc-wrapper = ${JSON.stringify(join(dir, 'rustc-wrapper'))}\n`);
    const rustc = (...args: string[]) => spawnSync(join(dir, 'rustc-wrapper'), ['/bin/echo', ...args], { encoding: 'utf8' }).stdout.trim();
    expect(rustc('a b', '--target', 'wasm32-unknown-unknown')).toBe(`a b --target wasm32-unknown-unknown --remap-path-prefix=${home}/.cargo=/laptop/.cargo`);
    expect(rustc('--crate-name', 'x')).toBe('--crate-name x');
    useCargoFolder(home, '/laptop/.cargo', { CARGO_HOME: '/elsewhere' });
    expect(rustc('wasm32-unknown-unknown')).toContain('=/elsewhere=/laptop/.cargo');
    for (const bad of ["/a'b", '/a b', 'a', '/a\nb', '/a=$(x)']) expect(() => useCargoFolder(home, bad, {}), bad).toThrow();
    const m = mini();
    expect((await run(m, [], { env: { CARGO_HOME: '/laptop/cargo' } })).code).toBe(0);
    expect(readFileSync(join(m.home, 'cargo-config'), 'utf8')).toContain('rustc-wrapper');
    expect(readFileSync(join(m.home, CHECK_DIR, 'rustc-wrapper'), 'utf8')).toContain(`${m.home}/.cargo=/laptop/cargo'`);
  });

  it('a run is alive by its sign of life, then by its process, and never past ten minutes without one', () => {
    const dir = testTempDir('alive-');
    writeFileSync(join(dir, 'alive'), '');
    const now = Date.now();
    const gone = spawnSync('true').pid;
    expect(runAlive(dir, state({ pid: gone }), now)).toBe(true);
    expect(runAlive(dir, state({ pid: gone }), now + DEAD_MS + 5_000)).toBe(false);
    expect(runAlive(dir, state(), now + DEAD_MS + 5_000)).toBe(true);
    expect(runAlive(dir, state(), now + DEAD_ANYWAY_MS + 5_000)).toBe(false);
  });

  it('follow gives the log from an offset, to the end once the run is done', async () => {
    const dir = testTempDir('follow-');
    const read = async (offset: number) => {
      let text = '';
      const code = await follow(dir, offset, { write: (b) => (text += b.toString()), poll: 5 });
      return [code, text];
    };
    expect(await read(0)).toEqual([EXIT.unknown, '']);
    writeFileSync(join(dir, 'run.log'), 'one\ntwo\n');
    writeState(dir, state({ phase: 'done', outcome: 'failed' }));
    expect(await read(4)).toEqual([EXIT.ok, 'two\n']);
    writeState(dir, state({ queuedAt: '2026-01-01T00:00:00.000Z' }));
    expect(await read(0)).toEqual([EXIT.dead, 'one\ntwo\n']);
  });

  it('reads what verify left: its log folder, a skipped rebuild, its files (never through a link)', () => {
    const tmp = testTempDir('logs-');
    const logs = join(tmp, 'hana-verify-AbC123');
    mkdirSync(join(logs, 'e.evidence'), { recursive: true });
    expect(logDirOf(`x\nLogs: ${logs}\nverify: y`)).toBe(logs);
    expect(logDirOf(`Logs: ${tmp}`)).toBeNull();
    expect(logDirOf('Logs: /nowhere/hana-verify-AbC123')).toBeNull();
    expect(quietSkips(logs)[0]).toMatch(/left no log/u);
    writeFileSync(join(logs, 'reviewed-near.log'), '  ok\nSKIP reviewed NEAR rebuild of x: Rust\n');
    expect(quietSkips(logs)).toEqual(['SKIP reviewed NEAR rebuild of x: Rust']);
    writeFileSync(join(logs, 'e.evidence', 'a'), '12');
    symlinkSync('/etc/hosts', join(logs, 'link'));
    expect(listFiles(logs)).toEqual([{ name: join('e.evidence', 'a'), size: 2 }, { name: 'reviewed-near.log', size: 43 }]);
    expect(missingBrowsers(`firefox v1\n  Install location:    ${logs}\n  Install location:    /none/webkit-1\n`)).toEqual(['/none/webkit-1']);
  });

  it('removes runs nobody collected after a week, and no newer one', () => {
    const runs = testTempDir('runs-');
    for (const d of ['old', 'new']) mkdirSync(join(runs, d));
    const old = new Date(Date.now() - KEEP_RUNS_MS - 60_000);
    utimesSync(join(runs, 'old'), old, old);
    pruneRuns(runs);
    expect(readdirSync(runs)).toEqual(['new']);
  });

  it('a runner that arrives cut short is never run', () => {
    const m = mini();
    const whole = Buffer.from('whole file\n');
    const cmd = sendCommand(RUN, createHash('sha256').update(whole).digest('hex'));
    const send = (input: Buffer) => spawnSync('/bin/sh', ['-c', cmd], { input, env: { HOME: m.home, PATH: process.env.PATH } }).status;
    const at = join(m.home, 'hana-release-check', RUN, 'runner.mjs');
    expect(send(whole.subarray(0, 4))).not.toBe(0);
    expect(existsSync(at)).toBe(false);
    expect(send(whole)).toBe(0);
    expect(readFileSync(at)).toEqual(whole);
  });
});
