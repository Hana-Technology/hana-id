// Names the vitest tests that used most of their time limit, on GitHub Actions only. Such a test passes until a runner
// is slow, then fails as "Test timed out": this shows it while it still passes. Every vitest config gets the reporter
// through `verifyRetry()` (scripts/vitest-retry.mjs) when GitHub's own GITHUB_ACTIONS=true is set, so the workflow needs
// nothing. Anywhere else nothing is added and the output is as before.
//
// Each finished test's time is compared with its own limit: its `timeout`, or its describe's, or the config's
// `testTimeout`. At SLOW_PERCENT or more it gets a warning on the run's page (the WARNINGS_PER_RUN nearest to their
// limit of each vitest run: GitHub shows ten a step) and a line in the job's summary (GITHUB_STEP_SUMMARY). It never fails
// a run and never changes the exit code: every part of it that could throw is caught.
//
// - vitest measures a test with its beforeEach and afterEach, though each hook has a limit of its own, so a test with a
//   long hook can be named too; vitest gives a reporter no hook times, so hooks are not checked.
// - A test that waits on purpose for most of its limit is listed in WAITS_ON_PURPOSE with why.
//
// No dependencies beyond Node's standard library, as scripts/vitest-retry.mjs.
import { appendFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A test that used this much of its limit is named (percent). */
export const SLOW_PERCENT = 60;
/** The most warnings one vitest run prints. */
export const WARNINGS_PER_RUN = 5;
/** The most tests one vitest run lists in the job summary (GitHub drops a step's summary over 1 MiB). */
export const SUMMARY_PER_RUN = 50;
/** The most characters of a test's name shown. */
const NAME_LENGTH = 300;

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Tests that wait on purpose for SLOW_PERCENT or more of their limit, by "<file> > <the whole title, its describes'
 * included>", and why. None does today: the tests that wait for a clock minute have limits with room for it. Prefer a
 * longer limit, with its reason beside it, to an entry here. Plain titles only (no `it.each` or `${…}`);
 * scripts/test/vitest-slow.test.ts fails when an entry names no test.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const WAITS_ON_PURPOSE = {};

/**
 * The reporters to add to a vitest run: this one on GitHub Actions, none anywhere else.
 *
 * @param {NodeJS.ProcessEnv} [env]
 */
export function slowTestReporters(env = process.env) {
  return env.GITHUB_ACTIONS === 'true' ? [slowTestReporter({ summary: env.GITHUB_STEP_SUMMARY || null })] : [];
}

/**
 * The time limit vitest used for a test, in ms; null when it had none (0 or Infinity) or vitest doesn't say. Read from
 * the test's internal task: vitest's public reporter API leaves the limit out. scripts/test/vitest-slow.test.ts runs a
 * real suite, so an upgrade that drops it fails there.
 *
 * @param {{ task?: { timeout?: unknown } }} testCase
 * @returns {number | null}
 */
export function limitOf(testCase) {
  const limit = testCase.task?.timeout;
  return typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? limit : null;
}

/** Text for one line: line breaks, other control characters and direction overrides out. */
const oneLine = (text) => String(text).replace(/[\p{Cc}\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ');

/** A test's name on one line, at most NAME_LENGTH characters. */
function shortName(name) {
  const chars = [...oneLine(name)];
  return chars.length > NAME_LENGTH ? `${chars.slice(0, NAME_LENGTH - 1).join('')}…` : chars.join('');
}

/** Text as Markdown shows it, literally: every punctuation mark escaped (HTML, links, tables and code included). */
export const markdownText = (text) => oneLine(text).replace(/[!-/:-@[-`{-~]/gu, '\\$&');

/** A value inside a `##[command name=value;…]text` line. */
const commandText = (text) => oneLine(text).replace(/%/gu, '%25').replace(/;/gu, '%3B').replace(/\]/gu, '%5D');

/**
 * A GitHub warning on a file. Written `##[warning …]`, not `::warning …::`: the runner takes `::` only at the start of
 * a line, and `pnpm -r` puts "packages/core test: " before each line of a package that runs beside another, so those
 * warnings were never shown. The runner finds `##[` anywhere in a line.
 *
 * @param {{ file: string, title: string, message: string }} w
 */
export const warningLine = ({ file, title, message }) => `##[warning file=${commandText(file)};title=${commandText(title)}]${commandText(message)}`;

const seconds = (ms) => `${Number((ms / 1000).toFixed(1))} s`;

/**
 * A vitest reporter (it runs in vitest's main process, so once however many workers there are).
 *
 * @param {{ summary?: string | null, root?: string, waits?: Readonly<Record<string, string>>, print?: (line: string) => void, cwd?: string }} [o]
 *   `summary` the job summary's file; `root` the repo root; `cwd` the package's folder
 */
export function slowTestReporter({ summary = null, root = REPO, waits = WAITS_ON_PURPOSE, print = (line) => console.log(line), cwd = process.cwd() } = {}) {
  /** @type {{ file: string, name: string, ms: number, limit: number, percent: number }[]} */
  const slow = [];
  const quietly = (fn) => {
    try {
      fn();
    } catch {
      // A report that can't be written must not touch the run.
    }
  };
  return {
    onTestCaseResult(testCase) {
      quietly(() => {
        const limit = limitOf(testCase);
        const d = testCase.diagnostic();
        if (limit === null || !d || testCase.result().state === 'skipped') return;
        // vitest adds a retried or repeated test's attempts up; the limit is each attempt's own.
        const ms = d.duration / (1 + (d.retryCount ?? 0) + (d.repeatCount ?? 0));
        if (!(ms * 100 >= limit * SLOW_PERCENT)) return;
        const file = relative(root, testCase.module.moduleId);
        if (Object.hasOwn(waits, `${file} > ${testCase.fullName}`)) return;
        slow.push({ file, name: shortName(testCase.fullName), ms, limit, percent: Math.floor((ms * 100) / limit) });
      });
    },
    onTestRunEnd() {
      if (!slow.length) return;
      // The nearest to its limit first; of two as near, the longer one.
      const list = slow.splice(0).sort((a, b) => b.ms / b.limit - a.ms / a.limit || b.ms - a.ms);
      quietly(() => {
        for (const t of list.slice(0, WARNINGS_PER_RUN)) {
          print(warningLine({ file: t.file, title: `Slow test: ${t.percent}% of its time limit`, message: `${seconds(t.ms)} of its ${seconds(t.limit)} (beforeEach and afterEach included): ${t.file} > ${t.name}` }));
        }
        if (list.length > WARNINGS_PER_RUN) print(`slow tests: ${list.length - WARNINGS_PER_RUN} more at ${SLOW_PERCENT}% or more of their time limit, in the job summary`);
      });
      quietly(() => {
        if (!summary) return;
        const lines = list.slice(0, SUMMARY_PER_RUN).map((t) => `- **${t.percent}%** (${seconds(t.ms)} of ${seconds(t.limit)}) ${markdownText(t.file)} \\> ${markdownText(t.name)}`);
        if (list.length > SUMMARY_PER_RUN) lines.push(`- and ${list.length - SUMMARY_PER_RUN} more`);
        // One write, so two packages running side by side don't mix their lines.
        appendFileSync(summary, `\n### Slow tests: ${markdownText(relative(root, cwd) || '.')}\n\nAt ${SLOW_PERCENT}% or more of their time limit, the nearest to it first:\n\n${lines.join('\n')}\n`);
      });
    },
  };
}
