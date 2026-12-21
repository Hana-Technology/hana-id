// gen-wrangler for Sonic in the staff mainnet demo (piece C1): MAINNET_DEMO_SONIC "on" (the API's half of the one Sonic
// switch: it then takes a demo event for 146) only when the manifest's evm.mainnet.preview block names 146; absent
// without it (every checked-in manifest), refused outside a testnet local*/sandbox* env.
import { loadEnv, type Manifest, manifestSchema } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { LOCAL_D1_ID, mainnetDemoSonicVars, wranglerConfig } from '../gen-wrangler.ts';

const { identityToken: _i, emailIssuer: _e, console: _c, files: _f, admin: _a, usage: _u, email: _m, ownerGrantDelayMs: _o, passkey: _p, evm: _v, ...base } = loadEnv('sandbox-dev');
const SONIC = { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' };
const BASE = { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' };
const withBlock = (chains: Record<string, unknown>): Manifest => manifestSchema.parse({ ...base, evm: { mainnet: { preview: { chains } } } });
const vars = (m: Manifest) => (wranglerConfig(m, LOCAL_D1_ID, {}) as { vars: Record<string, string> }).vars;

describe('MAINNET_DEMO_SONIC', () => {
  it('absent without a 146 block: every checked-in manifest, and a block for Base alone', () => {
    expect(vars(manifestSchema.parse(base))).not.toHaveProperty('MAINNET_DEMO_SONIC');
    expect(mainnetDemoSonicVars(loadEnv('sandbox-dev'))).toEqual({});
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
});
