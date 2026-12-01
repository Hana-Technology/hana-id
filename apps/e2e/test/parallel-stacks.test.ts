// What lets `pnpm verify --full` run one stack per browser side by side in one checkout (D942): each port base builds
// into a folder of its own, and the specs' copy of the approval window's countdown matches the page's.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILD_DIR, CONSOLE_DIR, PORTS } from '../src/stack.ts';

describe('stacks on different bases in one checkout', () => {
  it("build into a folder per port base, the console's SPA inside it", () => {
    expect(fileURLToPath(BUILD_DIR)).toMatch(new RegExp(`/apps/e2e/\\.build/base-${PORTS.partner}/$`, 'u'));
    expect(fileURLToPath(CONSOLE_DIR)).toBe(`${fileURLToPath(BUILD_DIR)}console/`);
  });

  it('keep the relayer key in .build/ itself, shared (each stack has its own mocked chain)', () => {
    const src = readFileSync(new URL('../src/relayer-key.ts', import.meta.url), 'utf8');
    expect(src).toContain("new URL('../.build/evm-relayer-key.json', import.meta.url)");
  });
});

describe("the specs' copy of the approval window's countdown", () => {
  it('is the page’s KEEP_OPEN_MS (tests/fixtures.ts closeAnswered and approval.spec.ts wait on it)', () => {
    const page = readFileSync(new URL('../../../packages/web/src/auth/approve-page.ts', import.meta.url), 'utf8');
    const fixtures = readFileSync(new URL('../tests/fixtures.ts', import.meta.url), 'utf8');
    const value = (text: string) => /export const KEEP_OPEN_MS = ([\d_]+);/u.exec(text)?.[1];
    expect(value(page)).toBeDefined();
    expect(value(fixtures)).toBe(value(page));
  });
});

describe("Playwright's output folder", () => {
  it('is one per port base, so runs side by side never empty each other’s traces (D942)', () => {
    const config = readFileSync(new URL('../playwright.config.ts', import.meta.url), 'utf8');
    expect(config).toContain('outputDir: `test-results/base-${portBase()}`');
  });
});

describe('a run that must start its own stack', () => {
  it('reuses a listening server only outside CI and when HANA_E2E_NO_REUSE is unset (pnpm verify sets it, D942)', () => {
    const config = readFileSync(new URL('../playwright.config.ts', import.meta.url), 'utf8');
    expect(config).toContain('reuseExistingServer: !CI && !process.env.HANA_E2E_NO_REUSE,');
  });
});
