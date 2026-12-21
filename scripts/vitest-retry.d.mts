// Types of vitest-retry.mjs (plain Node, so a vitest config loads it before anything is installed), for the configs.
interface RetryReporter {
  onTestCaseResult(testCase: {
    fullName: string;
    module: { moduleId: string };
    result(): { state: string; errors?: ReadonlyArray<{ message?: string }> };
    diagnostic(): { retryCount?: number; flaky?: boolean } | undefined;
  }): void;
  onTestRunEnd(testModules: ReadonlyArray<{ moduleId: string; errors(): { message?: string }[] }>, unhandled?: ReadonlyArray<{ message?: string }>): void;
}
export const RETRY_ENV: string;
export const TEST_LOG_ENV: string;
export const TEST_WORKERS_ENV: string;
export const VERIFY_TEST_TIMEOUT: number;
export function verifyRetry(env?: Record<string, string | undefined>): { retry?: number; testTimeout?: number; reporters?: ['default', RetryReporter]; maxWorkers?: number };
export function parseTestWorkers(value: string | undefined): number | null;
export function retryReporter(path: string | null, root?: string): RetryReporter;
