// The mutant: redaction switched off. The canary scenarios must then find leaks, so the no-leak test above is shown
// to catch a helper that passes an error's text on unredacted.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../redact.ts', () => ({
  redactor: () => (t: string) => t,
  describeError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const { leaks, said } = await import('./canary.ts');

describe('the canary test catches a helper without redaction', () => {
  it.each(['the send click throws quoting the address', 'the code step throws quoting the code and the key', 'the verify click throws quoting the code', 'the address step throws quoting the address'])(
    '%s leaks once redaction is off',
    async (name) => {
      const { text } = await said(name);
      expect(leaks(text)).not.toEqual([]);
    },
  );
});
