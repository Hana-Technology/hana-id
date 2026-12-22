// One retry for a failing vitest test under `pnpm verify` (D985), and a record of what each test did. Every vitest
// config spreads `verifyRetry()` into its `test` block. Outside verify it adds nothing: a plain `pnpm test` or
// `vitest run` keeps retry 0 and its own reporter (on GitHub Actions, and only there, scripts/vitest-slow.mjs's reporter
// is added beside vitest's own two). verify sets, for the steps whose tests may retry (the unit tests, the
// API's sandbox tests, the anvil lanes; never the docs checks):
//
//   HANA_TEST_RETRY=1                    retry a failing test once (vitest's own `retry`: the test, not its file); a
//                                        test or describe with `{ retry: 0 }` (the race tests) is still never
//                                        retried, and verify takes no pass on the retry from one that only looks like
//                                        a race test (scripts/race-tests.mjs)
//   HANA_VERIFY_TEST_LOG=<path>          where each test that passed only on its retry, and each test that failed,
//                                        is written, one JSON line each
//   HANA_TEST_WORKERS=<n>                the unit tests only (verify's unitWorkers: at most 2 workers a core across
//                                        the packages run side by side, fewer on a loaded machine): at most n vitest
//                                        workers for the package (vitest's `maxWorkers`); unset, vitest's own number
//                                        (the cores less one)
//
// Beside the retry, a test's time limit is VERIFY_TEST_TIMEOUT (15 s) instead of vitest's 5 s, unless the config sets
// its own (each config spreads `verifyRetry()` first, so its own `testTimeout` wins): under verify the whole repo's
// suites run side by side, and on 2026-12-21 tests of about 0.4 s alone went past 5 s on the Mac mini, both attempts.
// A test that hangs still fails, after 15 s.
//
// verify reads that file after the step: it lists each test that passed only on its retry, loudly, at the end of the
// run, and keeps the failed ones for `--full --resume` (scripts/verify.mjs). Files are named from the repo root. A
// change to this file runs every package and job in verify (VERIFY_FILES). No dependencies beyond Node's standard
// library: a config loads it before anything is installed for the test.
import { appendFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { slowTestReporters } from './vitest-slow.mjs';

/** The environment variable that turns the retry on (`1`; unset, empty or `0` is off). */
export const RETRY_ENV = 'HANA_TEST_RETRY';
/** The file the tests' records are written to. */
export const TEST_LOG_ENV = 'HANA_VERIFY_TEST_LOG';
/** At most this many vitest workers for the package (read only beside HANA_TEST_RETRY=1: under verify). */
export const TEST_WORKERS_ENV = 'HANA_TEST_WORKERS';
/** A test's time limit under verify, in ms, where its config sets none (vitest's own is 5 s). */
export const VERIFY_TEST_TIMEOUT = 15_000;

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The test options verify needs: `{}` when HANA_TEST_RETRY is off (on GitHub Actions the reporters vitest picks there by
 * itself, `default` and `github-actions`, and the slow tests' one); otherwise `retry: 1` and, beside vitest's default
 * reporter, one that records each test that passed only on its retry and each test that failed; `testTimeout`
 * VERIFY_TEST_TIMEOUT (a config's own, set after the spread, wins); and `maxWorkers` when
 * HANA_TEST_WORKERS is set (a whole number, 1 to 64). Throws on any other value, so a typo can't silently retry more or
 * run with a number nobody chose.
 *
 * @param {NodeJS.ProcessEnv} [env]
 */
export function verifyRetry(env = process.env) {
  const value = env[RETRY_ENV];
  const slow = slowTestReporters(env);
  if (value === undefined || value === '' || value === '0') return slow.length ? { reporters: ['default', 'github-actions', ...slow] } : {};
  if (value !== '1') throw new Error(`${RETRY_ENV} must be 0 or 1 (one retry at most), not ${JSON.stringify(value)}`);
  const workers = parseTestWorkers(env[TEST_WORKERS_ENV]);
  return { retry: 1, testTimeout: VERIFY_TEST_TIMEOUT, reporters: ['default', retryReporter(env[TEST_LOG_ENV] || null), ...slow], ...(workers === null ? {} : { maxWorkers: workers }) };
}

/**
 * HANA_TEST_WORKERS: unset or empty = null (vitest's own number); else a whole number 1 … 64. Throws on anything else.
 *
 * @param {string | undefined} value
 * @returns {number | null}
 */
export function parseTestWorkers(value) {
  if (value === undefined || value === '') return null;
  if (!/^[1-9]\d*$/u.test(value) || Number(value) > 64) throw new Error(`${TEST_WORKERS_ENV} must be a whole number of vitest workers per package, 1 to 64, not ${JSON.stringify(value)}`);
  return Number(value);
}

/** An error's first line, at most 200 characters. */
const firstLine = (e) => String(e?.message ?? 'an error').split('\n')[0].slice(0, 200);

/**
 * A vitest reporter. For each test that passed after a failed attempt: a line on the run's output and a JSON line
 * `{ kind: "flaky", file, test, retries, error }`, `error` the failed attempt's first line (vitest keeps a retried
 * test's errors), so a test that needed its retry can be fixed at its cause without catching it again. For each test
 * that failed: `{ kind: "failed", file, test, retried }` (`retried` false for a test that was never retried:
 * `{ retry: 0 }`); for a file that failed outside its tests (it didn't load, a hook failed): `{ kind: "failed", file,
 * test: "(the file: <error>)", retried: null }`. `file` from the repo root (the package's folder included).
 *
 * @param {string | null} path
 * @param {string} [root] the repo root
 */
export function retryReporter(path, root = REPO) {
  const write = (line) => {
    if (path) appendFileSync(path, `${JSON.stringify(line)}\n`);
  };
  const fileOf = (moduleId) => relative(root, moduleId);
  return {
    /** @param {{ fullName: string, module: { moduleId: string }, result(): { state: string, errors?: ReadonlyArray<{ message?: string }> }, diagnostic(): { retryCount?: number, flaky?: boolean } | undefined }} testCase */
    onTestCaseResult(testCase) {
      const d = testCase.diagnostic();
      const file = fileOf(testCase.module.moduleId);
      if (testCase.result().state === 'failed') {
        write({ kind: 'failed', file, test: testCase.fullName, retried: (d?.retryCount ?? 0) > 0 });
        return;
      }
      if (!d?.flaky) return;
      const failedTry = testCase.result().errors?.[0];
      const line = { kind: 'flaky', file, test: testCase.fullName, retries: d.retryCount ?? 1, ...(failedTry ? { error: firstLine(failedTry) } : {}) };
      console.log(`verify: PASSED ONLY ON A RETRY: ${line.file} > ${line.test}${line.error ? ` (the failed try: ${line.error})` : ''}`);
      write(line);
    },
    /**
     * Failures outside any test: a file that didn't load or whose hook failed, and errors vitest couldn't place.
     *
     * @param {ReadonlyArray<{ moduleId: string, errors(): { message?: string }[] }>} testModules
     * @param {ReadonlyArray<{ message?: string }>} unhandled
     */
    onTestRunEnd(testModules, unhandled = []) {
      for (const m of testModules ?? []) {
        const errors = m.errors?.() ?? [];
        if (errors.length) write({ kind: 'failed', file: fileOf(m.moduleId), test: `(the file: ${firstLine(errors[0])})`, retried: null });
      }
      for (const e of unhandled) write({ kind: 'failed', file: '(outside any test)', test: firstLine(e), retried: null });
    },
  };
}
