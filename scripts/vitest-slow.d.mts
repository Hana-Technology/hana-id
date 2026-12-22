// Types of vitest-slow.mjs, for the vitest configs (through vitest-retry.mjs) and its tests.
interface SlowTestCase {
  fullName: string;
  module: { moduleId: string };
  result(): { state: string };
  diagnostic(): { duration: number; retryCount?: number; repeatCount?: number } | undefined;
}
export interface SlowTestReporter {
  onTestCaseResult(testCase: SlowTestCase): void;
  onTestRunEnd(): void;
}
export const SLOW_PERCENT: number;
export const WARNINGS_PER_RUN: number;
export const SUMMARY_PER_RUN: number;
export const WAITS_ON_PURPOSE: Readonly<Record<string, string>>;
export function slowTestReporters(env?: Record<string, string | undefined>): SlowTestReporter[];
export function limitOf(testCase: object): number | null;
export function markdownText(text: string): string;
export function warningLine(w: { file: string; title: string; message: string }): string;
export function slowTestReporter(o?: { summary?: string | null; root?: string; waits?: Readonly<Record<string, string>>; print?: (line: string) => void; cwd?: string }): SlowTestReporter;
