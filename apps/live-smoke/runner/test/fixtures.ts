// Shared test data: a manifest shaped like a sandbox env's, with made-up hosts under the reserved `.test` domain.
import { smokeOrigins, type OriginsManifest } from '../origins.ts';

export const MANIFEST: OriginsManifest = {
  name: 'sandbox-x',
  network: 'testnet',
  apiUrl: 'https://api.ours.test',
  vaultOrigin: 'https://vault.ours.test',
  authOrigin: 'https://auth.ours.test',
  emailIssuer: { url: 'https://issuer.ours.test' },
  rpc: 'https://near-one.test',
  rpcFallback: 'https://near-two.test',
  rpcFallbackSpares: ['https://near-three.test/path'],
  evm: { preview: { chains: { '84532': { rpc: 'https://base-one.test', rpcFallback: 'https://base-two.test/rpc' }, '11155111': { rpc: 'https://sep-one.test', rpcFallback: 'https://sep-two.test' } } } },
};

export const ORIGINS = smokeOrigins(MANIFEST);
