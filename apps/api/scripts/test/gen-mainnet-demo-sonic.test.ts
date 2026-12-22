// gen-wrangler for Sonic in the staff mainnet demo (piece C1): MAINNET_DEMO_SONIC "on" (the API's half of the one Sonic
// switch: it then takes a demo event for 146) only when the manifest's evm.mainnet.preview block names 146; absent
// without it (every checked-in manifest but sandbox-dev's), refused outside a testnet local*/sandbox* env.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD } from '@hana-id/core/evm-preview/permit2-pins';
import { loadEnv, type Manifest, manifestSchema, repoRoot } from '@hana-id/env';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAINNET_PREVIEW_STATES, inMainnetPreviewState, mainnetPreviewStateOf } from '../../../../packages/env/src/mainnet-preview.fixture.ts';
import { LOCAL_D1_ID, main, mainnetDemoSonicVars, wranglerConfig } from '../gen-wrangler.ts';

const { identityToken: _i, emailIssuer: _e, console: _c, files: _f, admin: _a, usage: _u, email: _m, ownerGrantDelayMs: _o, passkey: _p, evm: _v, ...base } = loadEnv('sandbox-dev');
const SONIC = { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' };
const BASE = { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' };
const withBlock = (chains: Record<string, unknown>): Manifest => manifestSchema.parse({ ...base, evm: { mainnet: { preview: { chains } } } });
const vars = (m: Manifest) => (wranglerConfig(m, LOCAL_D1_ID, {}) as { vars: Record<string, string> }).vars;

describe('MAINNET_DEMO_SONIC', () => {
  it('sandbox-dev’s manifest has it on exactly when its block names Sonic (the switch); absent without a 146 block: every other checked-in manifest, and a block for Base alone', () => {
    expect(vars(manifestSchema.parse(base))).not.toHaveProperty('MAINNET_DEMO_SONIC');
    const dev = loadEnv('sandbox-dev');
    expect(mainnetDemoSonicVars(dev)).toEqual(mainnetPreviewStateOf(dev).sonic ? { MAINNET_DEMO_SONIC: 'on' } : {});
    for (const s of MAINNET_PREVIEW_STATES) expect(mainnetDemoSonicVars(manifestSchema.parse(inMainnetPreviewState(dev, s))), s.name).toEqual(s.sonic ? { MAINNET_DEMO_SONIC: 'on' } : {});
    const names = readdirSync(join(repoRoot, 'envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    expect(names).toContain('sandbox-dev');
    for (const n of names.filter((x) => x !== 'sandbox-dev')) expect(mainnetDemoSonicVars(loadEnv(n)), n).toEqual({});
    expect(vars(withBlock({ '8453': BASE }))).not.toHaveProperty('MAINNET_DEMO_SONIC');
  });

  it('"on" with a block naming 146, alone or with Base', () => {
    expect(vars(withBlock({ '146': SONIC })).MAINNET_DEMO_SONIC).toBe('on');
    expect(mainnetDemoSonicVars(withBlock({ '8453': BASE, '146': SONIC }))).toEqual({ MAINNET_DEMO_SONIC: 'on' });
  });

  it('refused outside a testnet dev env, even for a manifest that skipped the schema; an inherited key never counts', () => {
    const m = withBlock({ '146': SONIC });
    for (const [name, network] of [['staging', 'testnet'], ['production', 'testnet'], ['sandbox-dev', 'mainnet']] as const) {
      expect(() => mainnetDemoSonicVars({ ...m, name, network } as Manifest), `${name} ${network}`).toThrow(/staff mainnet demo's, for local\*\/sandbox\* testnet envs only/u);
    }
    const inherited = { ...m, evm: { mainnet: { preview: { chains: Object.create({ '146': SONIC }) as Record<string, never> } } } } as unknown as Manifest;
    expect(mainnetDemoSonicVars(inherited)).toEqual({});
  });

  it('`gen api` (main) refuses a 146 block while its Permit2 pin awaits the Tech Lead, and writes nothing; cleared, it writes "on"', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const dir = mkdtempSync(join(tmpdir(), 'gen-sonic-'));
    dirs.push(dir);
    const m = withBlock({ '146': SONIC });
    const run = (awaiting: readonly number[]) => main([m.name, '--usage-hyperdrive-id', 'off'], { dir, loadManifest: () => m, permit2Pins: PERMIT2_CODE_HASHES, permit2Awaiting: awaiting });
    // Today 146's pin is re-derived (off the awaiting list since 2026-12-22); held awaiting, it is refused.
    expect(PERMIT2_PINS_AWAITING_TECH_LEAD).not.toContain(146);
    expect(() => run([...PERMIT2_PINS_AWAITING_TECH_LEAD, 146])).toThrow(/evm\.mainnet\.preview\.chains\.146: the Permit2 pin for chain 146 awaits the Tech Lead's re-derive/u);
    expect(() => readFileSync(join(dir, 'wrangler.jsonc'), 'utf8')).toThrow();
    run(PERMIT2_PINS_AWAITING_TECH_LEAD);
    const written = JSON.parse(readFileSync(join(dir, 'wrangler.jsonc'), 'utf8').replace(/^\/\/.*\n/u, '')) as { vars: Record<string, string> };
    expect(written.vars.MAINNET_DEMO_SONIC).toBe('on');
  });
});

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
