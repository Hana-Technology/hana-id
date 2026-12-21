// The mutant: redaction switched off. The canary scenarios must then find leaks, both in the log lines and in the
// result's line, so the no-leak test is shown to catch a helper that passes an error's text on unredacted on either way
// out (describeError only formats: the helper's two redact calls are the only guard).
import { describe, expect, it, vi } from 'vitest';

vi.mock('../redact.ts', () => ({
  redactor: () => (t: string) => t,
  describeError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const { leaks, said } = await import('./canary.ts');

describe('the canary test catches a helper without redaction', () => {
  it.each([
    'the send click throws quoting the address',
    'the code step throws quoting the code and the key',
    'the verify click throws quoting the code',
    'the address step throws quoting the address',
    'the code step throws quoting the key split across lines',
    'the send click throws quoting the address HTML-escaped and the local part alone',
    'the verify click throws quoting the key percent-encoded byte by byte',
  ])('%s leaks in the logs and in the result once redaction is off', async (name) => {
    const { logs, result } = await said(name);
    expect(leaks(logs)).not.toEqual([]);
    expect(leaks(result)).not.toEqual([]);
  });
});
