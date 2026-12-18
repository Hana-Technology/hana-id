// The stack's control endpoints and switches exist only under apps/e2e: no deployed code names them or imports the
// stack, so nothing the e2e stack adds (the mainnet demo's staff switch and event rows, the Solana and Sui test env)
// can reach the API Worker or the vault and pages.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCES = ['apps/api/src', 'packages/web/src'];

/** Every file under `dir`. */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
}

describe('apps/api and packages/web have no e2e stack hook', () => {
  it('no `/__e2e/`, no HANA_E2E and no import of apps/e2e under their src', () => {
    const found: string[] = [];
    for (const src of SOURCES) {
      const dir = join(ROOT, src);
      expect(statSync(dir).isDirectory()).toBe(true);
      for (const f of files(dir)) {
        const text = readFileSync(f, 'utf8');
        for (const re of [/\/__e2e\//u, /HANA_E2E/u, /(?:\bfrom\s*|\bimport\s*\(?\s*)['"][^'"]*(?:apps\/e2e|\.\.\/e2e\/)/u]) if (re.test(text)) found.push(`${f.slice(ROOT.length)}: ${re}`);
      }
    }
    expect(found).toEqual([]);
  });
});
