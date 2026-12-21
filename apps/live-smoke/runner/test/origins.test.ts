import { describe, expect, it } from 'vitest';
import { loadEnv } from '@hana-id/env';
import { smokeOrigins } from '../origins.ts';
import { MANIFEST, ORIGINS } from './fixtures.ts';

describe('origins from the manifest', () => {
  it('classes our Workers and the providers by host', () => {
    expect([...ORIGINS.ourHosts].sort()).toEqual(['api.ours.test', 'auth.ours.test', 'issuer.ours.test', 'vault.ours.test']);
    expect(ORIGINS.previewHosts).toEqual({ '84532': ['base-one.test', 'base-two.test'], '11155111': ['sep-one.test', 'sep-two.test'] });
    expect(ORIGINS.nearHosts).toEqual(['near-one.test', 'near-two.test', 'near-three.test']);
    expect(ORIGINS.providerHosts.size).toBe(7);
    expect(ORIGINS.vaultOrigin).toBe('https://vault.ours.test');
  });
  it('refuses mainnet and any env that is not local*/sandbox*', () => {
    expect(() => smokeOrigins({ ...MANIFEST, network: 'mainnet' })).toThrow(/refused/u);
    expect(() => smokeOrigins({ ...MANIFEST, name: 'production' })).toThrow(/refused/u);
  });
  it('refuses a manifest without the vault, auth or API origin', () => {
    expect(() => smokeOrigins({ ...MANIFEST, authOrigin: undefined })).toThrow(/no authOrigin/u);
  });
  it('reads the checked-in sandbox-dev manifest: its preview chains and its Workers', () => {
    const o = smokeOrigins(loadEnv('sandbox-dev'));
    const m = loadEnv('sandbox-dev');
    expect(o.ourHosts.has(new URL(m.vaultOrigin as string).host)).toBe(true);
    expect(Object.keys(o.previewHosts).sort()).toEqual(['11155111', '84532']);
    for (const h of Object.values(o.previewHosts).flat()) expect(o.ourHosts.has(h)).toBe(false);
  });
});
