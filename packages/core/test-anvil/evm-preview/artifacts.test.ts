// fixtures/artifacts.json is what fixtures/src/Fixtures.sol compiles to: built again here into a temporary directory
// (when forge is installed; offline, solc 0.8.28 as foundry.toml pins it) and compared. A stale file fails with how to
// regenerate it.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const FORGE = spawnSync('forge', ['--version'], { stdio: 'ignore' }).status === 0;
const SKIP = !FORGE && process.env.HANA_ANVIL_REQUIRED !== '1';

describe.skipIf(SKIP)('EVM preview fixtures', () => {
  it('artifacts.json matches a fresh build of src/Fixtures.sol (else: cd fixtures && forge build && node generate.mjs)', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'hana-evm-preview-fixtures-'));
    try {
      const r = spawnSync('forge', ['build', '--root', HERE, '--out', join(tmp, 'out'), '--cache-path', join(tmp, 'cache')], { encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
      const { artifacts } = (await import(join(HERE, 'generate.mjs'))) as { artifacts: (out: string) => unknown };
      const fresh = JSON.parse(JSON.stringify(artifacts(join(tmp, 'out'))));
      expect(fresh).toEqual(JSON.parse(readFileSync(join(HERE, 'artifacts.json'), 'utf8')));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
