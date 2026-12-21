// The build-time refusals: the page builds only for a testnet local*/sandbox* env, a pk_test_ key, and chains the
// manifest's evm.preview names. Also run against every real manifest in envs/ ("dev env only").
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isPublishableKey, isTestPublishableKey } from '@hana-id/core';
import { isDevEnv, loadEnv } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { LIVE_SMOKE_ORIGIN, type LiveSmokeManifest, isDevEnvName, isTestKey, liveSmokeConfig } from '../src/config.ts';

const KEY = 'pk_test_LDdtACFeHCNnfAE7rjZJchv7C88kHEPu7';
// A well-formed live key's shape, built so no scanner mistakes it for a real one.
const LIVE_KEY = `pk_live_${'x'.repeat(24)}`;
const CHAINS = {
  '84532': { rpc: 'https://base.example', rpcFallback: 'https://base2.example' },
  '11155111': { rpc: 'https://sep.example', rpcFallback: 'https://sep2.example' },
};
const dev = (over: Partial<LiveSmokeManifest> = {}): LiveSmokeManifest => ({ name: 'sandbox-x', network: 'testnet', vaultOrigin: 'https://vault.example', evm: { preview: { chains: CHAINS } }, ...over });

describe('liveSmokeConfig', () => {
  it('builds for a testnet sandbox* or local* env: the env, key, vault and the chains with their preview rpc', () => {
    expect(liveSmokeConfig(dev(), KEY)).toEqual({
      environment: 'sandbox-x',
      publishableKey: KEY,
      vaultOrigin: 'https://vault.example',
      chains: [
        { id: 84532, rpcUrl: 'https://base.example' },
        { id: 11155111, rpcUrl: 'https://sep.example' },
      ],
    });
    expect(liveSmokeConfig(dev({ name: 'local' }), KEY).environment).toBe('local');
  });

  it.each([
    ['staging', 'testnet'],
    ['production', 'testnet'],
    ['prod-sandbox', 'testnet'],
    ['sandbox-dev', 'mainnet'],
    ['local', 'mainnet'],
  ])('refuses %s on %s', (name, network) => {
    expect(() => liveSmokeConfig(dev({ name, network }), KEY)).toThrow(/builds only for a testnet local\*\/sandbox\* env/u);
  });

  it('refuses a missing or blank key, a live key and a malformed one', () => {
    expect(() => liveSmokeConfig(dev(), undefined)).toThrow(/set HANA_LIVE_SMOKE_PUBLISHABLE_KEY/u);
    expect(() => liveSmokeConfig(dev(), '  ')).toThrow(/set HANA_LIVE_SMOKE_PUBLISHABLE_KEY/u);
    expect(() => liveSmokeConfig(dev(), LIVE_KEY)).toThrow(/must be a pk_test_ key/u);
    expect(() => liveSmokeConfig(dev(), 'pk_test_short')).toThrow(/must be a pk_test_ key/u);
  });

  it('refuses a call chain the manifest has no preview for, or no preview block at all', () => {
    expect(() => liveSmokeConfig(dev({ evm: { preview: { chains: { '84532': CHAINS['84532'] } } } }), KEY)).toThrow(/chain 11155111 is not in envs\/sandbox-x\.json evm\.preview\.chains/u);
    expect(() => liveSmokeConfig(dev({ evm: undefined }), KEY)).toThrow(/chain 84532 is not in/u);
    expect(() => liveSmokeConfig(dev(), KEY, [84532, 1])).toThrow(/chain 1 is not in/u);
  });

  it('does not take a chain from the prototype', () => {
    expect(() => liveSmokeConfig(dev({ evm: { preview: { chains: {} } } }), KEY, [84532])).toThrow(/chain 84532 is not in/u);
  });

  it('refuses an env without a vault', () => {
    expect(() => liveSmokeConfig(dev({ vaultOrigin: undefined }), KEY)).toThrow(/no vaultOrigin/u);
  });

  it('serves on http://localhost:5176 only (free of smoke 5173 and demo 5174)', () => {
    expect(LIVE_SMOKE_ORIGIN).toBe('http://localhost:5176');
  });
});

describe('dev env only: the real manifests', () => {
  const envs = readdirSync(join(import.meta.dirname, '../../../envs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));

  it.each(envs)('%s: builds only if it is a testnet local*/sandbox* env', (name) => {
    const m = loadEnv(name);
    const isDev = m.network === 'testnet' && /^(local|sandbox)/u.test(m.name);
    if (isDev) expect(liveSmokeConfig(m, KEY).environment).toBe(name);
    else expect(() => liveSmokeConfig(m, KEY)).toThrow(/builds only for/u);
  });

  it('sandbox-dev builds; the same manifest renamed or on mainnet does not', () => {
    const m = loadEnv('sandbox-dev');
    expect(liveSmokeConfig(m, KEY).chains.map((c) => c.id)).toEqual([84532, 11155111]);
    expect(() => liveSmokeConfig({ ...m, name: 'staging' }, KEY)).toThrow(/builds only for/u);
    expect(() => liveSmokeConfig({ ...m, network: 'mainnet' }, KEY)).toThrow(/builds only for/u);
  });
});

describe('the inlined rules agree with the shared ones', () => {
  it.each(['sandbox-dev', 'sandbox', 'local', 'local-e2e', 'staging', 'production', 'xsandbox', 'Sandbox', ''])('isDevEnvName(%j)', (n) => {
    expect(isDevEnvName(n)).toBe(isDevEnv(n));
  });

  it.each([KEY, LIVE_KEY, 'pk_test_short', 'pk_test_0OIl0OIl0OIl0OIl0', `pk_test_${'a'.repeat(64)}`, `pk_test_${'a'.repeat(65)}`, ' pk_test_LDdtACFeHCNnfAE7rjZJchv7C88kHEPu7'])('isTestKey(%j)', (k) => {
    expect(isTestKey(k)).toBe(isPublishableKey(k) && isTestPublishableKey(k));
  });
});
