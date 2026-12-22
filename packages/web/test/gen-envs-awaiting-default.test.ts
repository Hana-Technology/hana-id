// The page build's Permit2 gate with no awaiting list passed: it reads core's PERMIT2_PINS_AWAITING_TECH_LEAD. Here
// core's list is mocked to hold Base and Sonic mainnet again (as before the Tech Lead's re-derive of 2026-12-22), so a
// build that dropped the default (an empty list in its place) would take the block, and this file fails.
import { type Manifest, loadEnv, manifestSchema } from '@hana-id/env';
import { describe, expect, it, vi } from 'vitest';
import { awaitingPinProblems, envsModule, mainnetPreviewProblems } from '../scripts/gen-envs.ts';

vi.mock('@hana-id/core/evm-preview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@hana-id/core/evm-preview')>()),
  PERMIT2_PINS_AWAITING_TECH_LEAD: Object.freeze([421614, 8453, 146]),
}));

const { approvalWindow: _w, evm: _e, ...sandbox } = loadEnv('sandbox-dev');
const withBlock = (chains: Record<string, unknown>): Manifest => manifestSchema.parse({ ...sandbox, evm: { mainnet: { preview: { chains } } } });
const BASE = { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' };
const SONIC = { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' };

describe('core’s awaiting list is the default everywhere in the page build', () => {
  it('with 8453 and 146 on core’s list, a block naming either is refused by envsModule, mainnetPreviewProblems and awaitingPinProblems', () => {
    for (const [id, c] of [['8453', BASE], ['146', SONIC]] as const) {
      const m = withBlock({ [id]: c });
      expect(mainnetPreviewProblems(m), id).toEqual([expect.stringMatching(new RegExp(`evm\\.mainnet\\.preview\\.chains\\.${id}: the Permit2 pin for chain ${id} awaits the Tech Lead's re-derive`, 'u'))]);
      expect(awaitingPinProblems(undefined, undefined, [m]), id).toEqual([expect.stringMatching(new RegExp(`^chain ${id} is in the preview's PREVIEW_MAINNET_DEMO_CHAINS`, 'u'))]);
      expect(() => envsModule([m]), id).toThrow(new RegExp(`chains\\.${id}: the Permit2 pin for chain ${id} awaits`, 'u'));
    }
  });

  it('an explicit empty list still takes it: the refusal above comes from the default alone', () => {
    expect(() => envsModule([withBlock({ '8453': BASE, '146': SONIC })], { permit2Awaiting: [] })).not.toThrow();
  });
});
