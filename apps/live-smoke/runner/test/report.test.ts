import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reportMarkdown, summaryLine, writeReport, type RunReport } from '../report.ts';

const REPORT: RunReport = {
  env: 'sandbox-x',
  startedAt: '2026-12-21T10:00:00.000Z',
  durationMs: 12_300,
  forced: true,
  engines: ['chromium'],
  results: [
    { check: 'personal-sign', engine: 'chromium', verdict: { kind: 'passed' }, ms: 4_000 },
    { check: 'preview-unknown-11155111', engine: 'chromium', verdict: { kind: 'provider', host: 'sep-two.test', cause: 'quota', reason: 'HTTP 429' }, ms: 2_000 },
    { check: 'preview-plain-11155111', engine: 'chromium', verdict: { kind: 'not-run-budget', host: 'sep-two.test', reason: 'refused | earlier' }, ms: 0 },
  ],
  hosts: [{ host: 'sep-two.test', requests: 3, statuses: { '200': 2, '429': 1 }, failures: {}, limitErrors: 0, totalMs: 300, maxMs: 200 }],
  budget: [{ host: 'sep-two.test', spent: 3, cap: 12, refused: 'HTTP 429' }],
  notes: ['The cool-down was overridden with --force.'],
};

describe('the report', () => {
  it('one summary line with counts, the provider named and the exit code', () => {
    expect(summaryLine(REPORT)).toBe('live smoke sandbox-x: 1 passed, 1 provider (sep-two.test quota), 1 not run budget, exit 2');
    expect(summaryLine({ env: 'e', results: [] })).toBe('live smoke e: no checks ran, exit 2');
  });
  it('the Markdown has every check, the hosts against the budget, and the --force note', () => {
    const md = reportMarkdown(REPORT);
    expect(md).toContain('| personal-sign | chromium | passed | 4.0 s |');
    expect(md).toContain('| sep-two.test | 3 | 12 (refused: HTTP 429) | 200×2, 429×1 | - | 0 | 100 ms | 200 ms |');
    expect(md).toContain('refused \\| earlier');
    expect(md).toContain('Cool-down overridden');
  });
  it('writes the Markdown and the JSON side by side', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lsr-report-'));
    const path = writeReport(REPORT, dir);
    expect(path).toBe(join(dir, 'sandbox-x-2026-12-21T10-00-00-000Z.md'));
    const json = JSON.parse(readFileSync(path.replace(/\.md$/u, '.json'), 'utf8')) as { exitCode: number; summary: string };
    expect(json.exitCode).toBe(2);
    expect(json.summary).toBe(summaryLine(REPORT));
  });
});
