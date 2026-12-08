// `pnpm verify` runs Playwright with one retry for a failing test (D985), but never for the timing-dependent security
// checks (playwright.config.ts): a pass on the second try there is a regression. Those spec files set their own
// retries to 0, and a new test of that kind must land in such a file.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const TESTS = join(import.meta.dirname, '..', 'tests');
const NO_RETRY = 'test.describe.configure({ retries: 0 });';

/** The spec files never retried, and why. */
const NO_RETRY_SPECS: Record<string, string> = {
  'approval.spec.ts': 'the Approve guard, the scripted double-click, the opacity-0 launcher and overlay, the follow-up in the same popup',
  'approval-summary.spec.ts': 'the guard still holding after the details open',
  'approve-in-click.spec.ts': 'the reused approval window, fake requests posted to it',
  'home-shell.spec.ts': "the move flow's guarded Continue",
  'mainnet-demo.spec.ts': 'the guarded key reveal',
};

/** Test titles that name a timing-dependent security check. */
const SECURITY_TIMING = /\bguard(?:ed)?\b|double-click|opacity-0|reuse the one approval window|same open popup|fake requests/u;

const titles = (text: string) => [...text.matchAll(/^\s*test\(\s*(['"`])(.*?)\1/gmu)].map((m) => m[2]!);

describe('Playwright retries (D985)', () => {
  it('the security spec files set their retries to 0, at the top level', () => {
    for (const file of Object.keys(NO_RETRY_SPECS)) {
      const text = readFileSync(join(TESTS, file), 'utf8');
      expect(text.split('\n').filter((l) => l === NO_RETRY), file).toHaveLength(1);
    }
  });

  it('every test titled as a timing-dependent security check is in one of them', () => {
    const outside = readdirSync(TESTS)
      .filter((f) => f.endsWith('.spec.ts') && !(f in NO_RETRY_SPECS))
      .flatMap((f) => titles(readFileSync(join(TESTS, f), 'utf8')).filter((t) => SECURITY_TIMING.test(t)).map((t) => `${f}: ${t}`));
    expect(outside).toEqual([]);
  });

  it('the pattern finds the known ones (so the check above checks something)', () => {
    const found = Object.keys(NO_RETRY_SPECS).filter((f) => titles(readFileSync(join(TESTS, f), 'utf8')).some((t) => SECURITY_TIMING.test(t)));
    expect(found.sort()).toEqual(Object.keys(NO_RETRY_SPECS).sort());
  });
});
