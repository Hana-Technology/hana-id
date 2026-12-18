// Journear's Sodax network table and hub-asset table (packages/core/src/sodax-networks.ts, sodax-hub-assets.ts; simpler
// approvals piece 6, pieces C and F; D1078) against the installed @sodax/types config, the package they cite: each
// network's chain id, asset manager and relay id are the ones Sodax gives it; each hub-asset entry's token is the token
// Sodax lists on that network, its hub asset is the one Sodax gives it, and its decimals are Sodax's too; each sodaUSDC
// vault member is Sodax's USDC on its network. A @sodax/types upgrade that moves any of these fails this test, so the
// tables are re-reviewed before they ship (docs/program-review.md "When").
import { SODAX_HUB_ASSETS, SODAX_NETWORKS, SODAX_PAYOUT_NETWORKS, SODAX_USDC_VAULT_MEMBERS, SODAX_USDC_VAULT_PAYOUT_MEMBERS } from '@hana-id/core/decode';
import { MAINNET_DEMO } from '@hana-id/core/mainnet-demo';
import { ChainKeys, relayConfig, spokeChainConfig } from '@sodax/types';
import { describe, expect, it } from 'vitest';

type Token = { symbol: string; address: string; hubAsset: string; decimals: number };
type Spoke = { chain: { chainId: number | string }; addresses: { assetManager: string; connection?: string; assetManagerConfigId?: string }; supportedTokens: Record<string, Token> };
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
  sui: ChainKeys.SUI_MAINNET,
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
    if (n.kind === 'sui') {
      // Sui (piece M5b): Sodax names its Config and the connection State as `package::module::object`. The package in
      // its config is version 1's (where the types live); the reviewed package (version 11) is the Config's
      // `latest_package_id`, read from the chain: this checks the two objects, never the package.
      expect(config.addresses.assetManagerConfigId).toBe(n.config.objectId);
      expect(config.addresses.assetManager.split('::').slice(1)).toEqual(['asset_manager', n.config.objectId]);
      expect(config.addresses.assetManager.split('::')[0]).not.toBe(n.assetManager.package);
      expect(config.addresses.connection!.split('::').slice(1)).toEqual(['connectionv3', n.connection.objectId]);
    } else expect(config.addresses.assetManager).toBe(n.assetManager);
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

  // Stage A1: Solana and Sui (a spoke network since piece M5b, but still payout only for the demo), the mainnet demo's
  // swaps and bridge to them.
  const PAYOUT_KEYS = { solana: ChainKeys.SOLANA_MAINNET, sui: ChainKeys.SUI_MAINNET } as const;
  it.each(SODAX_PAYOUT_NETWORKS.map((n) => [n.id, n] as const))('%s (payout only): its relay id', (_id, n) => {
    expect((relayConfig.relayChainIdMap as unknown as Record<string, bigint>)[PAYOUT_KEYS[n.id]]).toBe(BigInt(n.relayChainId));
  });

  it.each(SODAX_USDC_VAULT_PAYOUT_MEMBERS.map((m) => [m.network, m] as const))('the sodaUSDC vault member on %s (payout only) is Sodax’s USDC there', (_n, m) => {
    const usdc = tokensOf(PAYOUT_KEYS[m.network]).find((t) => t.symbol === 'USDC');
    expect(usdc?.hubAsset.toLowerCase()).toBe(m.hubAsset.toLowerCase());
    expect(usdc?.decimals).toBe(m.decimals);
  });

  it.each([
    ['solana', MAINNET_DEMO.solana],
    ['sui', MAINNET_DEMO.sui],
  ] as const)('the mainnet demo’s payout assets on %s are the tokens Sodax lists there, with their hub assets and decimals', (network, listing) => {
    const tokens = tokensOf(PAYOUT_KEYS[network]);
    const native = tokens.find((t) => t.symbol === listing.native.symbol);
    // The coin: Solana's system program id, Sui's 0x2::sui::SUI in its long form.
    expect(native?.address).toBe(network === 'solana' ? '11111111111111111111111111111111' : `0x${'0'.repeat(63)}2::sui::SUI`);
    expect([native?.hubAsset.toLowerCase(), native?.decimals]).toEqual([listing.native.sodaxHubAsset?.toLowerCase(), listing.native.decimals]);
    for (const [id, a] of Object.entries(listing.tokens)) {
      const t = tokens.find((x) => x.address === id);
      expect([t?.symbol, t?.hubAsset.toLowerCase(), t?.decimals], id).toEqual([a.symbol, a.sodaxHubAsset?.toLowerCase(), a.decimals]);
    }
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
    // Sodax names a Stellar token by its asset contract, an EVM coin by the zero address, SUI by its long coin type.
    const kind = SODAX_NETWORKS.find((n) => n.id === h.network)?.kind;
    const native = kind === 'sui' ? `0x${'0'.repeat(63)}2::sui::SUI` : '0x0000000000000000000000000000000000000000';
    const id = kind === 'stellar' ? h.assetContract : h.spoke === 'native' ? native : h.spoke;
    const t = listed.find((x) => x.address.toLowerCase() === id?.toLowerCase());
    expect(t, String(id)).toBeDefined();
    expect(t!.symbol).toBe(h.symbol);
    expect(t!.decimals).toBe(h.decimals);
    expect(t!.hubAsset.toLowerCase()).toBe(h.hubAsset.toLowerCase());
  });
});
