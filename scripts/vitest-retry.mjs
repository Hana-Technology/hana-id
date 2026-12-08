// One retry for a failing vitest test under `pnpm verify` (D985), and a record of each test that passed only on it.
// Every vitest config spreads `verifyRetry()` into its `test` block. Outside verify it adds nothing: a plain
// `pnpm test` or `vitest run` keeps retry 0 and its own reporter. verify sets, for the steps whose tests may retry
// (the unit tests, the API's sandbox tests, the anvil lanes; never the docs checks):
//
//   HANA_TEST_RETRY=1                    retry a failing test once (vitest's own `retry`: the test, not its file)
//   HANA_VERIFY_FLAKY_LOG=<path>         where a test that passed only on its retry is written, one JSON line each
//
// verify reads that file after the step and lists each such test, loudly, at the end of the run (scripts/verify.mjs).
// A change to this file runs every package and job in verify (VERIFY_FILES). No dependencies beyond Node's standard
// library: a config loads it before anything is installed for the test.
import { appendFileSync } from 'node:fs';
import { relative } from 'node:path';

/** The environment variable that turns the retry on (`1`; unset, empty or `0` is off). */
export const RETRY_ENV = 'HANA_TEST_RETRY';
/** The file a test that passed only on its retry is written to. */
export const FLAKY_LOG_ENV = 'HANA_VERIFY_FLAKY_LOG';

/**
 * The test options verify's retry needs: `{}` when HANA_TEST_RETRY is off; otherwise `retry: 1` and, beside vitest's
 * default reporter, one that records each test that passed only on its retry. Throws on any other value, so a typo
 * can't silently retry more.
 *
 * @param {NodeJS.ProcessEnv} [env]
 */
export function verifyRetry(env = process.env) {
  const value = env[RETRY_ENV];
  if (value === undefined || value === '' || value === '0') return {};
  if (value !== '1') throw new Error(`${RETRY_ENV} must be 0 or 1 (one retry at most), not ${JSON.stringify(value)}`);
  return { retry: 1, reporters: ['default', flakyReporter(env[FLAKY_LOG_ENV] || null)] };
}

/**
 * A vitest reporter: for each test that passed after a failed attempt, a line on the run's output and, with a path,
 * a JSON line `{ file, test, retries }` appended to it (`file` from the package's folder).
 *
 * @param {string | null} path
 */
export function flakyReporter(path) {
  return {
    /** @param {{ fullName: string, module: { moduleId: string }, diagnostic(): { retryCount?: number, flaky?: boolean } | undefined }} testCase */
    onTestCaseResult(testCase) {
      const d = testCase.diagnostic();
      if (!d?.flaky) return;
      const line = { file: relative(process.cwd(), testCase.module.moduleId), test: testCase.fullName, retries: d.retryCount ?? 1 };
      console.log(`verify: PASSED ONLY ON A RETRY: ${line.file} > ${line.test}`);
      if (path) appendFileSync(path, `${JSON.stringify(line)}\n`);
    },
  };
}
