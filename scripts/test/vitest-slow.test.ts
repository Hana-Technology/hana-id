// scripts/vitest-slow.mjs: which tests are named, the warning and the summary line as GitHub reads them, the list of
// tests that wait on purpose, and a real vitest run on a small suite.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { verifyRetry } from '../vitest-retry.mjs';
import { SUMMARY_PER_RUN, WAITS_ON_PURPOSE, WARNINGS_PER_RUN, limitOf, markdownText, slowTestReporter, slowTestReporters, warningLine } from '../vitest-slow.mjs';
import { testTempDir } from './temp.ts';
import { testsOf } from '../race-tests.mjs';

type Case = Parameters<ReturnType<typeof slowTestReporter>['onTestCaseResult']>[0];
const FILE = 'packages/x/test/a.test.ts';
const done = (name: string, duration: number, timeout: unknown = 5_000, o: { state?: string; retryCount?: number; repeatCount?: number } = {}): Case =>
  ({ fullName: name, module: { moduleId: `/repo/${FILE}` }, task: { timeout }, result: () => ({ state: o.state ?? 'passed' }), diagnostic: () => ({ duration, retryCount: o.retryCount, repeatCount: o.repeatCount }) }) as Case;

/** What a run of these tests prints and writes. */
function report(cases: Case[], waits: Record<string, string> = {}) {
  const lines: string[] = [];
  const summary = join(testTempDir('slow-'), 'summary.md');
  const r = slowTestReporter({ summary, root: '/repo', cwd: '/repo/packages/x', waits, print: (l) => lines.push(l) });
  for (const c of cases) r.onTestCaseResult(c);
  r.onTestRunEnd();
  return { lines, warnings: lines.map(read).filter((w) => w !== null), summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '' };
}

/** A log line read as GitHub's runner reads one (ActionCommand.cs: `::` only at its start, `##[` anywhere in it). */
function read(line: string) {
  const at = line.indexOf('##[');
  const end = line.indexOf(']', at);
  if (line.trimStart().startsWith('::') || at < 0 || end < 0) return null;
  const plain = (s: string) => s.replaceAll('%3B', ';').replaceAll('%0D', '\r').replaceAll('%0A', '\n').replaceAll('%5D', ']').replaceAll('%25', '%');
  const [command, ...rest] = line.slice(at + 3, end).split(' ');
  const props = Object.fromEntries(rest.join(' ').split(';').map((p) => [p.slice(0, p.indexOf('=')), plain(p.slice(p.indexOf('=') + 1))]));
  return { command, ...props, message: plain(line.slice(end + 1)) } as { command: string; file: string; title: string; message: string };
}

describe('which tests are named', () => {
  it('at 60% of its own limit and over, not under', () => {
    const { warnings, summary } = report([done('under', 2_999), done('at', 3_000), done('over', 4_500), done('a longer limit', 4_500, 30_000), done('timed out', 5_001, 5_000, { state: 'failed' })]);
    expect(warnings).toEqual([
      { command: 'warning', file: FILE, title: 'Slow test: 100% of its time limit', message: `5 s of its 5 s (beforeEach and afterEach included): ${FILE} > timed out` },
      { command: 'warning', file: FILE, title: 'Slow test: 90% of its time limit', message: `4.5 s of its 5 s (beforeEach and afterEach included): ${FILE} > over` },
      { command: 'warning', file: FILE, title: 'Slow test: 60% of its time limit', message: `3 s of its 5 s (beforeEach and afterEach included): ${FILE} > at` },
    ]);
    expect(summary.trim().split('\n')).toEqual([
      '### Slow tests: packages\\/x',
      '',
      'At 60% or more of their time limit, the nearest to it first:',
      '',
      '- **100%** (5 s of 5 s) packages\\/x\\/test\\/a\\.test\\.ts \\> timed out',
      '- **90%** (4.5 s of 5 s) packages\\/x\\/test\\/a\\.test\\.ts \\> over',
      '- **60%** (3 s of 5 s) packages\\/x\\/test\\/a\\.test\\.ts \\> at',
    ]);
  });

  it('never a test without a limit, a skipped one, or one with no time; then nothing is printed or written', () => {
    for (const none of [undefined, 0, -1, Number.POSITIVE_INFINITY, Number.NaN, '5000']) expect(limitOf({ task: { timeout: none } }), String(none)).toBeNull();
    expect(limitOf({})).toBeNull();
    const unfinished = { ...done('x', 0), diagnostic: () => undefined };
    expect(report([done('none', 9_000, null), done('zero', 9_000, 0), done('skipped', 4_000, 5_000, { state: 'skipped' }), unfinished])).toEqual({ lines: [], warnings: [], summary: '' });
  });

  it('one attempt’s time for a retried or repeated test (vitest adds them up)', () => {
    expect(report([done('retried', 4_000, 5_000, { retryCount: 1 }), done('repeated', 6_000, 5_000, { repeatCount: 2 })]).lines).toEqual([]);
    expect(report([done('retried', 7_000, 5_000, { retryCount: 1 })]).warnings).toMatchObject([{ title: 'Slow test: 70% of its time limit' }]);
  });

  it('warns about the nearest to their limits only, and lists more in the summary, up to its own cap', () => {
    const many = Array.from({ length: SUMMARY_PER_RUN + 3 }, (_, i) => done(`t${i}`, 3_000 + i));
    const { lines, warnings, summary } = report(many);
    expect(warnings.map((w) => w.message.split(' > ')[1])).toEqual(['t52', 't51', 't50', 't49', 't48']);
    expect(lines).toHaveLength(WARNINGS_PER_RUN + 1);
    expect(lines.at(-1)).toBe(`slow tests: ${many.length - WARNINGS_PER_RUN} more at 60% or more of their time limit, in the job summary`);
    const items = summary.split('\n').filter((l) => l.startsWith('- '));
    expect([items.length, items[0]!.endsWith('t52'), items.at(-1)]).toEqual([SUMMARY_PER_RUN + 1, true, '- and 3 more']);
  });
});

describe('names in a workflow command and in Markdown', () => {
  it('a name can’t end the command, start another, or add a line; the runner reads it back whole', () => {
    const name = 'a]b;c=d%0A::error::x ##[error]y 100%5D';
    const line = warningLine({ file: 'a;b].ts', title: 't;file=other]', message: `${name}\r\n::error::z` });
    expect(line).not.toMatch(/[\r\n]/u);
    expect(read(line)).toEqual({ command: 'warning', file: 'a;b].ts', title: 't;file=other]', message: `${name} ::error::z` });
    // As pnpm prints it for a package that runs beside others.
    expect(read(`packages/core test: ${line}`)).toEqual(read(line));
  });

  it('a name shows literally in the summary, on one line', () => {
    expect(markdownText('<img src=x> [a](b) `c` *d* _e_ | #1 & \\')).toBe('\\<img src\\=x\\> \\[a\\]\\(b\\) \\`c\\` \\*d\\* \\_e\\_ \\| \\#1 \\& \\\\');
    expect(markdownText('one\n\n# two\u2028\u202ethree\u001b[31m')).toBe('one \\# two three \\[31m');
  });

  it('a long name is cut, never its time and limit', () => {
    const { warnings, summary } = report([done('😀'.repeat(400), 4_000)]);
    expect(warnings[0]!.message).toBe(`4 s of its 5 s (beforeEach and afterEach included): ${FILE} > ${'😀'.repeat(299)}…`);
    expect(summary).toContain('(4 s of 5 s)');
  });
});

describe('it never touches the run', () => {
  it('a test it can’t read, a print that throws and a summary that can’t be written are all let go', () => {
    const summary = join(testTempDir('slow-'), 'no', 'such', 'folder.md');
    const r = slowTestReporter({ summary, root: '/repo', print: () => { throw new Error('EPIPE'); } });
    expect(() => {
      r.onTestCaseResult({} as Case);
      r.onTestCaseResult(done('slow', 4_000));
      r.onTestRunEnd();
    }).not.toThrow();
  });

  it('only where GitHub sets GITHUB_ACTIONS=true, beside the reporters vitest would pick itself; with verify’s retry too', () => {
    for (const env of [{}, { GITHUB_ACTIONS: '' }, { GITHUB_ACTIONS: 'false' }, { CI: 'true' }]) {
      expect(slowTestReporters(env)).toEqual([]);
      expect(verifyRetry(env)).toEqual({});
      expect(verifyRetry({ ...env, HANA_TEST_RETRY: '1' }).reporters).toHaveLength(2);
    }
    const on = verifyRetry({ GITHUB_ACTIONS: 'true' });
    expect(Object.keys(on)).toEqual(['reporters']);
    expect(on.reporters).toEqual(['default', 'github-actions', { onTestCaseResult: expect.any(Function), onTestRunEnd: expect.any(Function) }]);
    expect(verifyRetry({ GITHUB_ACTIONS: 'true', HANA_TEST_RETRY: '1' }).reporters).toHaveLength(3);
  });
});

/** The entries that name no test of their file, by its whole plain title, or give no reason. */
function stale(waits: Readonly<Record<string, string>>, textOf: (file: string) => string | null): string[] {
  return Object.entries(waits).filter(([key, why]) => {
    const file = key.split(' > ', 1)[0]!;
    const text = textOf(file);
    return !why.trim() || text === null || !testsOf(file, text).some((t) => !t.path.includes('${') && `${file} > ${t.path.replace(/\\(.)/gu, '$1')}` === key);
  }).map(([key]) => key);
}

describe('the tests that wait on purpose', () => {
  it('a listed test is not named, the others are', () => {
    expect(report([done('group > waits', 4_000), done('other', 4_000)], { [`${FILE} > group > waits`]: 'it waits' }).warnings.map((w) => w.message.split(' > ')[1])).toEqual(['other']);
  });

  it('each entry of WAITS_ON_PURPOSE names a test that exists and says why', () => {
    expect(stale(WAITS_ON_PURPOSE, (f) => (existsSync(join(repoRoot, f)) ? readFileSync(join(repoRoot, f), 'utf8') : null))).toEqual([]);
  });

  it('an entry whose file, describe or title is gone, or that has no reason, is stale', () => {
    const text = "describe('group', () => {\n  it('it\\'s waiting', async () => {\n  });\n});\n";
    const textOf = (f: string) => (f === 'a.test.ts' ? text : null);
    expect(stale({ "a.test.ts > group > it's waiting": 'why' }, textOf)).toEqual([]);
    const bad = { "b.test.ts > group > it's waiting": 'why', "a.test.ts > it's waiting": 'why', 'a.test.ts > group > waiting': 'why' };
    expect(stale(bad, textOf)).toEqual(Object.keys(bad));
    expect(stale({ "a.test.ts > group > it's waiting": ' ' }, textOf)).toHaveLength(1);
  });
});

describe('a real vitest run', () => {
  const root = fileURLToPath(new URL('./fixtures/slow-tests/', import.meta.url));
  const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
  const run = async (env: Record<string, string>) => {
    const summary = join(testTempDir('slow-run-'), 'summary.md');
    const clean = { ...process.env, HANA_TEST_RETRY: '', GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: summary, NO_COLOR: '1', ...env };
    const r = await promisify(execFile)(process.execPath, [vitest, 'run', '--root', root], { cwd: root, env: clean }).then(
      (x) => ({ code: 0 as number, out: x.stdout + x.stderr }),
      (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, out: e.stdout + e.stderr }),
    );
    return { ...r, warnings: r.out.split('\n').map(read).filter((w) => w?.command === 'warning'), summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '' };
  };

  // Process starts and real waits: three runs of the small suite side by side, about 7 s each.
  it('names the two tests near their own limits (so vitest still gives a reporter each test’s limit) and leaves the exit code', async () => {
    const [local, passing, failing] = await Promise.all([run({}), run({ GITHUB_ACTIONS: 'true' }), run({ GITHUB_ACTIONS: 'true', SLOW_FIXTURE_FAIL: '1' })]);
    expect([local.code, passing.code, failing.code], passing.out).toEqual([0, 0, 1]);
    expect([local.warnings, local.summary]).toEqual([[], '']);
    expect(local.out).not.toMatch(/slow test/iu);
    for (const r of [passing, failing]) {
      expect(r.warnings.map((w) => w!.message.replace(/^\S+ s /u, '')).sort(), r.out).toEqual([
        'of its 4.8 s (beforeEach and afterEach included): scripts/test/fixtures/slow-tests/own.check.mjs > uses 66% of its own limit',
        'of its 5 s (beforeEach and afterEach included): scripts/test/fixtures/slow-tests/near.check.mjs > uses 64% of the default limit; 100% [a](b) <b>',
      ]);
      expect(r.summary).toContain('### Slow tests: scripts\\/test\\/fixtures\\/slow\\-tests');
      expect(r.summary.match(/^- \*\*\d+%\*\*/gmu)).toHaveLength(2);
    }
  }, 90_000);
});
