// gen-wrangler for Sui phase 1: the SUI_GRAPHQL_ORIGINS var from the manifest's `sui` block (the vault page's CSP reads
// it, test/vault-page.test.ts) and SUI_WALLETS "on" (the API's own Sui switch, src/sui/switch.ts), absent without the
// block, refused outside a testnet local*/sandbox* env.
import { loadEnv, type Manifest, manifestSchema } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { LOCAL_D1_ID, suiVars, vaultChainOrigins, wranglerConfig } from '../gen-wrangler.ts';

const { identityToken: _i, emailIssuer: _e, console: _c, files: _f, admin: _a, usage: _u, email: _m, ownerGrantDelayMs: _o, passkey: _p, evm: _v, ...base } = loadEnv('sandbox-dev');
const block = { network: 'testnet', graphql: 'https://graphql.testnet.sui.io/graphql', graphqlFallback: 'https://sui-testnet.fallback.example/graphql' };
const withSui = (sui: unknown = block, m: Record<string, unknown> = base): Manifest => manifestSchema.parse({ ...m, sui });
const vars = (m: Manifest) => (wranglerConfig(m, LOCAL_D1_ID, {}) as { vars: Record<string, string> }).vars;

describe('SUI_GRAPHQL_ORIGINS and SUI_WALLETS', () => {
  it('absent without the block (every checked-in manifest)', () => {
    expect(vars(manifestSchema.parse(base))).not.toHaveProperty('SUI_GRAPHQL_ORIGINS');
    expect(vars(manifestSchema.parse(base))).not.toHaveProperty('SUI_WALLETS');
    expect(suiVars(loadEnv('sandbox-dev'))).toEqual({});
  });

  it('with it: the providers’ origins (no path), sorted, each once', () => {
    expect(JSON.parse(vars(withSui()).SUI_GRAPHQL_ORIGINS!)).toEqual(['https://graphql.testnet.sui.io', 'https://sui-testnet.fallback.example']);
    expect(JSON.parse(vars(withSui({ network: 'testnet', graphql: 'https://graphql.testnet.sui.io/graphql' })).SUI_GRAPHQL_ORIGINS!)).toEqual(['https://graphql.testnet.sui.io']);
  });

  it('with it: the API’s Sui switch on, and Solana’s left off', () => {
    const v = vars(withSui());
    expect(v.SUI_WALLETS).toBe('on');
    expect(v).not.toHaveProperty('SOLANA_WALLETS');
    expect(v).not.toHaveProperty('SOLANA_RPC_ORIGINS');
  });

  it('refused outside a dev env or off testnet, even for a manifest that skipped the schema', () => {
    const staging = { ...withSui(), name: 'staging' } as Manifest;
    expect(() => suiVars(staging)).toThrow(/local\*\/sandbox\* envs only/u);
    expect(() => suiVars({ ...withSui(), network: 'mainnet' } as unknown as Manifest)).toThrow(/testnet only/u);
  });
});

describe('SUI_GRAPHQL_ORIGINS with `sui.mainnet` (M2b, D1164)', () => {
  const mainnet = { grpc: 'https://fullnode.mainnet.sui.io', grpcFallback: 'https://rpc-mainnet.suiscan.xyz', preview: { grpc: 'https://fullnode.mainnet.sui.io', grpcFallback: 'https://rpc-mainnet.suiscan.xyz' } };

  it('the wider list: the testnet GraphQL and mainnet gRPC origins, sorted, each once; no new var', () => {
    const v = vars(withSui({ ...block, mainnet }));
    expect(JSON.parse(v.SUI_GRAPHQL_ORIGINS!)).toEqual(['https://fullnode.mainnet.sui.io', 'https://graphql.testnet.sui.io', 'https://rpc-mainnet.suiscan.xyz', 'https://sui-testnet.fallback.example']);
    expect(Object.keys(v).filter((k) => k.includes('SUI')).sort()).toEqual(['SUI_GRAPHQL_ORIGINS', 'SUI_WALLETS']);
    // D1137 point 3: one testnet provider with the mainnet pair.
    expect(JSON.parse(vars(withSui({ network: 'testnet', graphql: block.graphql, mainnet })).SUI_GRAPHQL_ORIGINS!)).toEqual(['https://fullnode.mainnet.sui.io', 'https://graphql.testnet.sui.io', 'https://rpc-mainnet.suiscan.xyz']);
  });

  it('at most the 4 origins the vault page reads: the widest manifest fits, one more throws', () => {
    expect(JSON.parse(vars(withSui({ ...block, mainnet })).SUI_GRAPHQL_ORIGINS!)).toHaveLength(4);
    expect(() => vaultChainOrigins(withSui(), 'SUI_GRAPHQL_ORIGINS', ['https://a.test', 'https://b.test', 'https://c.test', 'https://d.test', 'https://e.test'])).toThrow(/SUI_GRAPHQL_ORIGINS 5 origins/u);
  });

  it('absent sub-block: byte for byte what it was', () => {
    expect(vars(withSui()).SUI_GRAPHQL_ORIGINS).toBe('["https://graphql.testnet.sui.io","https://sui-testnet.fallback.example"]');
  });

  it('refused outside a dev env, even for a manifest that skipped the schema', () => {
    const m = withSui({ ...block, mainnet });
    expect(() => suiVars({ ...m, name: 'staging' } as Manifest)).toThrow(/local\*\/sandbox\* envs only/u);
    expect(() => suiVars({ ...m, network: 'mainnet' } as unknown as Manifest)).toThrow(/testnet only/u);
    expect(() => withSui({ ...block, mainnet }, { ...base, name: 'staging' })).toThrow();
  });
});
