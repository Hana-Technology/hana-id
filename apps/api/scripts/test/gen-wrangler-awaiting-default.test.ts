// `gen api`'s CLI passes core's PERMIT2_PINS_AWAITING_TECH_LEAD to the pages' configs. Here core's list is mocked to
// hold Base and Sonic mainnet again (as before the Tech Lead's re-derive of 2026-12-22), so a CLI that passed an empty
// list (or none) in its place would write the config, and this file fails.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Manifest, loadEnv, manifestSchema } from '@hana-id/env';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cli } from '../gen-wrangler.ts';

vi.mock('@hana-id/core/evm-preview/permit2-pins', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@hana-id/core/evm-preview/permit2-pins')>()),
  PERMIT2_PINS_AWAITING_TECH_LEAD: Object.freeze([421614, 8453, 146]),
}));

const { identityToken: _i, emailIssuer: _e, console: _c, files: _f, admin: _a, usage: _u, email: _m, ownerGrantDelayMs: _o, passkey: _p, evm: _v, ...base } = loadEnv('sandbox-dev');
const withBlock = (chains: Record<string, unknown>): Manifest => manifestSchema.parse({ ...base, evm: { mainnet: { preview: { chains } } } });
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('gen api: core’s awaiting list is what the CLI checks against', () => {
  it('with 146 on core’s list, a 146 block is refused and nothing is written', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = mkdtempSync(join(tmpdir(), 'gen-awaiting-'));
    dirs.push(dir);
    const m = withBlock({ '146': { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' } });
    await expect(cli([m.name, '--usage-hyperdrive-id', 'off'], { dir, loadManifest: () => m })).rejects.toThrow(/evm\.mainnet\.preview\.chains\.146: the Permit2 pin for chain 146 awaits the Tech Lead's re-derive/u);
    expect(readdirSync(dir)).toEqual([]);
  });
});
