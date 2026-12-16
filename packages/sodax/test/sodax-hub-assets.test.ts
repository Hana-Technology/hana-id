// Journear's Sodax network table and hub-asset table (packages/core/src/sodax-networks.ts, sodax-hub-assets.ts; simpler
// approvals piece 6, pieces C and F; D1078) against the installed @sodax/types config, the package they cite: each
// network's chain id, asset manager and relay id are the ones Sodax gives it; each hub-asset entry's token is the token
// Sodax lists on that network, its hub asset is the one Sodax gives it, and its decimals are Sodax's too; each sodaUSDC
// vault member is Sodax's USDC on its network. A @sodax/types upgrade that moves any of these fails this test, so the
// tables are re-reviewed before they ship (docs/program-review.md "When").
import { SODAX_HUB_ASSETS, SODAX_NETWORKS, SODAX_USDC_VAULT_MEMBERS } from '@hana-id/core/decode';
import { ChainKeys, relayConfig, spokeChainConfig } from '@sodax/types';
import { describe, expect, it } from 'vitest';

type Token = { symbol: string; address: string; hubAsset: string; decimals: number };
type Spoke = { chain: { chainId: number | string }; addresses: { assetManager: string; connection?: string }; supportedTokens: Record<string, Token> };
const configOf = (key: string): Spoke => (spokeChainConfig as unknown as Record<string, Spoke>)[key]!;
const tokensOf = (key: string) => Object.values(configOf(key).supportedTokens);

/** Each Sodax network of Journear's table, by its id, as @sodax/types keys it. A network missing here fails the test. */
const SODAX_KEYS: Readonly<Record<string, string>> = {
  base: ChainKeys.BASE_MAINNET,
  stellar: ChainKeys.STELLAR_MAINNET,
  arbitrum: ChainKeys.ARBITRUM_MAINNET,
  optimism: ChainKeys.OPTIMISM_MAINNET,
  polygon: ChainKeys.POLYGON_MAINNET,
  bnb: ChainKeys.BSC_MAINNET,
  avalanche: ChainKeys.AVALANCHE_MAINNET,
  ethereum: ChainKeys.ETHEREUM_MAINNET,
};
const keyOf = (network: string): string => {
  const key = Object.hasOwn(SODAX_KEYS, network) ? SODAX_KEYS[network] : undefined;
  if (!key) throw new Error(`no @sodax/types key for the Sodax network ${network}`);
  return key;
};

describe('the Sodax network table vs @sodax/types', () => {
  it.each(SODAX_NETWORKS.map((n) => [n.id, n] as const))('%s: its chain id, asset manager and relay id', (_id, n) => {
    const key = keyOf(n.id);
    const config = configOf(key);
    expect(config.addresses.assetManager).toBe(n.assetManager);
    if (n.kind === 'evm') expect(config.chain.chainId).toBe(n.chainId);
    expect((relayConfig.relayChainIdMap as unknown as Record<string, bigint>)[key]).toBe(BigInt(n.relayChainId));
  });

  // The upgrade watch's record (scripts/lib/reviewed-programs-record.ts) watches each EVM network's message layer at the
  // address its network record names, or the hub's: that is Sodax's `connection` on the network (BNB Chain's is its own).
  it.each(SODAX_NETWORKS.filter((n) => n.kind === 'evm').map((n) => [n.id, n] as const))('%s: the upgrade watch records Sodax’s message layer there', async (_id, n) => {
    const { REVIEWED_PROGRAM_RECORD: R } = await import('../../../scripts/lib/reviewed-programs-record.ts');
    const net = R.networks[n.id as keyof typeof R.networks] as { messageLayer?: string };
    const layer = R.programs.find((p) => p.id === `sodax-message-layer-${n.id}`);
    expect(layer).toMatchObject({ kind: 'evm-proxy', network: n.id });
    const connection = configOf(keyOf(n.id)).addresses.connection!.toLowerCase();
    expect((layer as { proxy: string }).proxy).toBe(connection);
    expect(net.messageLayer ?? '0x4555ac13d7338d9e671584c1d118c06b2a3c88ed').toBe(connection);
  });

  it.each(SODAX_USDC_VAULT_MEMBERS.map((m) => [m.network, m] as const))('the sodaUSDC vault member on %s is Sodax’s USDC there', (_n, m) => {
    const usdc = tokensOf(keyOf(m.network)).find((t) => t.symbol === 'USDC');
    expect(usdc?.hubAsset.toLowerCase()).toBe(m.hubAsset.toLowerCase());
    expect(usdc?.decimals).toBe(m.decimals);
  });
});

describe('the Sodax hub-asset table vs @sodax/types', () => {
  it.each(SODAX_HUB_ASSETS.map((h) => [`${h.symbol} on ${h.network}`, h] as const))('%s', (_n, h) => {
    const listed = tokensOf(keyOf(h.network));
    // Sodax names a Stellar token by its asset contract, an EVM coin by the zero address.
    const stellar = SODAX_NETWORKS.find((n) => n.id === h.network)?.kind === 'stellar';
    const id = stellar ? h.assetContract : h.spoke === 'native' ? '0x0000000000000000000000000000000000000000' : h.spoke;
    const t = listed.find((x) => x.address.toLowerCase() === id?.toLowerCase());
    expect(t, String(id)).toBeDefined();
    expect(t!.symbol).toBe(h.symbol);
    expect(t!.decimals).toBe(h.decimals);
    expect(t!.hubAsset.toLowerCase()).toBe(h.hubAsset.toLowerCase());
  });
});
