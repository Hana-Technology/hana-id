// gen-wrangler for Solana phase 1: the SOLANA_RPC_ORIGINS var from the manifest's `solana` block (the vault page's CSP
// reads it, test/vault-page.test.ts) and SOLANA_WALLETS "on" (the API's own Solana switch, D1099), absent without the block, refused outside a testnet local*/sandbox* env.
import { loadEnv, type Manifest, manifestSchema } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { LOCAL_D1_ID, solanaVars, wranglerConfig } from '../gen-wrangler.ts';

const { identityToken: _i, emailIssuer: _e, console: _c, files: _f, admin: _a, usage: _u, email: _m, ownerGrantDelayMs: _o, passkey: _p, evm: _v, ...base } = loadEnv('sandbox-dev');
const block = { network: 'devnet', rpc: 'https://api.devnet.solana.com', rpcFallback: 'https://solana-devnet.gateway.tatum.io' };
const withSolana = (solana: unknown = block, m: Record<string, unknown> = base): Manifest => manifestSchema.parse({ ...m, solana });
const vars = (m: Manifest) => (wranglerConfig(m, LOCAL_D1_ID, {}) as { vars: Record<string, string> }).vars;

describe('SOLANA_RPC_ORIGINS', () => {
  it('absent without the block (every checked-in manifest)', () => {
    expect(vars(manifestSchema.parse(base))).not.toHaveProperty('SOLANA_RPC_ORIGINS');
    expect(vars(manifestSchema.parse(base))).not.toHaveProperty('SOLANA_WALLETS');
    expect(solanaVars(loadEnv('sandbox-dev'))).toEqual({});
  });

  it('with it: the providers’ origins, sorted, each once', () => {
    const v = vars(withSolana());
    expect(JSON.parse(v.SOLANA_RPC_ORIGINS!)).toEqual(['https://api.devnet.solana.com', 'https://solana-devnet.gateway.tatum.io']);
    expect(JSON.parse(vars(withSolana({ network: 'devnet', rpc: 'https://api.devnet.solana.com' })).SOLANA_RPC_ORIGINS!)).toEqual(['https://api.devnet.solana.com']);
  });

  it('with it: the API’s Solana switch on (D1099)', () => {
    expect(vars(withSolana()).SOLANA_WALLETS).toBe('on');
    expect(vars(withSolana({ network: 'devnet', rpc: 'https://api.devnet.solana.com' })).SOLANA_WALLETS).toBe('on');
  });

  it('refused outside a dev env, even for a manifest that skipped the schema', () => {
    const staging = { ...withSolana(), name: 'staging' } as Manifest;
    expect(() => solanaVars(staging)).toThrow(/local\*\/sandbox\* envs only/u);
    expect(() => solanaVars({ ...withSolana(), network: 'mainnet' } as unknown as Manifest)).toThrow(/testnet only/u);
  });
});
