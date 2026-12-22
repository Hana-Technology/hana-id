// deploy:env's pre-flight checks an `evm.mainnet.preview` block against core's PERMIT2_PINS_AWAITING_TECH_LEAD when no
// list is passed. Here core's list is mocked to hold Base and Sonic mainnet again (as before the Tech Lead's re-derive
// of 2026-12-22), so a pre-flight that passed an empty list in its place would take the block, and this file fails.
import { readFileSync } from 'node:fs';
import { PERMIT2_CODE_HASHES } from '@hana-id/core/evm-preview/permit2-pins';
import { manifestPath } from '@hana-id/env';
import { describe, expect, it, vi } from 'vitest';
import { type GitRun, NO_DOTENV_SCAN, preflight, previewRefusals } from '../lib/deploy-env.ts';

vi.mock('@hana-id/core/evm-preview/permit2-pins', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@hana-id/core/evm-preview/permit2-pins')>()),
  PERMIT2_PINS_AWAITING_TECH_LEAD: Object.freeze([421614, 8453, 146]),
}));

const ENV = 'sandbox-dev';
const real = JSON.parse(readFileSync(manifestPath(ENV), 'utf8')) as { evm?: Record<string, unknown> };
const withBlock = (id: string, c: unknown) => JSON.stringify({ ...real, evm: { ...real.evm, mainnet: { preview: { chains: { [id]: c } } } } }, null, 2);
const CHAINS = { '8453': { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' }, '146': { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' } } as const;
/** git as a clean tree on a commit: the pin check is all this file looks at. */
const git: GitRun = (args) => {
  const k = args.join(' ');
  if (k.startsWith('status ')) return { status: 0, stdout: '' };
  if (k.startsWith('tag ')) return { status: 0, stdout: '\n' };
  return { status: 0, stdout: `${'a'.repeat(40)}\n` };
};

describe('deploy:env’s pre-flight: core’s awaiting list is the default', () => {
  for (const [id, c] of Object.entries(CHAINS)) {
    it(`with ${id} on core’s list, its block is refused (previewRefusals and the pre-flight, no list passed)`, () => {
      const pre = preflight({ env: ENV, manifestText: withBlock(id, c), processEnv: {}, git, readStamp: () => null, now: Date.UTC(2026, 11, 22), skipVerifyReason: 'test', stampsSelected: false, dotEnv: NO_DOTENV_SCAN });
      const awaits = new RegExp(`evm\\.mainnet\\.preview\\.chains\\.${id}: the Permit2 pin for chain ${id} awaits the Tech Lead's re-derive`, 'u');
      expect(pre.manifest, id).not.toBeNull();
      expect(pre.refusals.some((r) => awaits.test(r)), `${id}: ${pre.refusals.join(' | ')}`).toBe(true);
      expect(previewRefusals(pre.manifest!, PERMIT2_CODE_HASHES).some((r) => awaits.test(r)), id).toBe(true);
      expect(previewRefusals(pre.manifest!, PERMIT2_CODE_HASHES, [])).toEqual([]);
    });
  }
});
