// Journear's Sodax hub-asset table (packages/core/src/sodax-hub-assets.ts; simpler approvals piece 6, piece C; D1078)
// against the installed @sodax/types config, the package it cites: each entry's token is the token Sodax lists on that
// chain, its hub asset is the one Sodax gives it, and its decimals are Sodax's too. A @sodax/types upgrade that moves
// a hub asset fails this test, so the table is re-reviewed before it ships (docs/program-review.md "When").
import { SODAX_HUB_ASSETS } from '@hana-id/core/decode';
import { ChainKeys, spokeChainConfig } from '@sodax/types';
import { describe, expect, it } from 'vitest';

type Token = { symbol: string; address: string; hubAsset: string; decimals: number };
const tokensOf = (key: string) => Object.values((spokeChainConfig as unknown as Record<string, { supportedTokens: Record<string, Token> }>)[key]!.supportedTokens);

describe('the Sodax hub-asset table vs @sodax/types', () => {
  it.each(SODAX_HUB_ASSETS.map((h) => [`${h.symbol} on ${h.chain}`, h] as const))('%s', (_n, h) => {
    const listed = tokensOf(h.chain === 'Base' ? ChainKeys.BASE_MAINNET : ChainKeys.STELLAR_MAINNET);
    // Sodax names a Stellar token by its asset contract, an EVM coin by the zero address.
    const id = h.chain === 'Stellar' ? h.assetContract : h.spoke === 'native' ? '0x0000000000000000000000000000000000000000' : h.spoke;
    const t = listed.find((x) => x.address.toLowerCase() === id?.toLowerCase());
    expect(t, String(id)).toBeDefined();
    expect(t!.symbol).toBe(h.symbol);
    expect(t!.decimals).toBe(h.decimals);
    expect(t!.hubAsset.toLowerCase()).toBe(h.hubAsset.toLowerCase());
  });
});
