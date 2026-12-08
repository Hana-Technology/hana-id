// A Playwright reporter for `pnpm verify` (D985): it writes each test attempt's result as soon as that attempt ends,
// one JSON line each, to the file HANA_VERIFY_TEST_LOG names (verify sets it beside the step's log). Playwright's own
// JSON report is written only at the end of a run, and not at all when the run is killed; this file survives a stop or
// a crash up to the last attempt that ended, so a timing-dependent security check that failed (one never retried) is
// still known when verify had to stop the step (scripts/verify.mjs playwrightLogResults). verify passes it on the
// command line (`--reporter=list,json,../../scripts/playwright-tests.mjs`); without HANA_VERIFY_TEST_LOG it writes
// nothing. No dependencies beyond Node's standard library.
import { appendFileSync } from 'node:fs';
import { relative } from 'node:path';

/** The file the attempts are written to (the same variable as the vitest records, scripts/vitest-retry.mjs). */
export const TEST_LOG_ENV = 'HANA_VERIFY_TEST_LOG';

/**
 * One attempt as a record: the test named as verify names it from Playwright's JSON report ("<file>:<line> › <describes
 * and title> [<project>]", the file from the config's rootDir), the attempt's status and the test's expected one, which
 * attempt it was and how many retries the test has (0: never retried), and the files it left (traces, screenshots).
 */
export function attemptRecord(test, result, rootDir) {
  const [, project, , ...titles] = test.titlePath();
  return {
    kind: 'attempt',
    test: `${relative(rootDir, test.location.file)}:${test.location.line} › ${titles.join(' › ')}${project ? ` [${project}]` : ''}`,
    status: result.status,
    expected: test.expectedStatus,
    retry: result.retry,
    retries: test.retries,
    attachments: (result.attachments ?? []).map((a) => a.path).filter((p) => typeof p === 'string'),
  };
}

export default class VerifyTestLog {
  constructor() {
    this.path = process.env[TEST_LOG_ENV] || null;
    this.rootDir = process.cwd();
    // Written before any test runs: a file without it was never this reporter's (verify then can't read the results).
    this.write({ kind: 'start' });
  }

  printsToStdio() {
    return false;
  }

  onBegin(config) {
    this.rootDir = config.rootDir;
  }

  onTestEnd(test, result) {
    this.write(attemptRecord(test, result, this.rootDir));
  }

  onEnd(result) {
    this.write({ kind: 'end', status: result.status });
  }

  write(record) {
    if (this.path) appendFileSync(this.path, `${JSON.stringify(record)}\n`);
  }
}
