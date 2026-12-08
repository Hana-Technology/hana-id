// Types of vitest-retry.mjs (plain Node, so a vitest config loads it before anything is installed), for the configs.
interface FlakyReporter {
  onTestCaseResult(testCase: { fullName: string; module: { moduleId: string }; diagnostic(): { retryCount?: number; flaky?: boolean } | undefined }): void;
}
export const RETRY_ENV: string;
export const FLAKY_LOG_ENV: string;
export function verifyRetry(env?: Record<string, string | undefined>): { retry?: number; reporters?: ['default', FlakyReporter] };
export function flakyReporter(path: string | null): FlakyReporter;
