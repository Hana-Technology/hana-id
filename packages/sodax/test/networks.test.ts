// Every EVM chain the installed @sodax/types lists is one Journear's approval window names (@hana-id/core's
// evmChainInfo), as a real-money network, with the native coin Sodax gives it, or one listed below as not supported,
// which Journear handles exactly as any chain it doesn't know. A @sodax/types upgrade that adds an EVM chain fails this
// test until the chain is either checked against its own docs and the public registries and named, or listed as not
// supported. Naming a chain allows nothing: a test app still refuses every one of them, and the mainnet demo stays
// Base only.
import { MAINNET_DEMO_EVM_CHAINS, VERIFIED_CONTRACTS, evmChainInfo, evmNativeUnits, isTestEvmChain, mainnetOfRequest, parsePortRequest, verifiedContract } from '@hana-id/core';
import { SODAX_HUB_ASSETS, SODAX_NETWORKS } from '@hana-id/core/decode';
import { baseChainInfo, spokeChainConfig } from '@sodax/types';
import { describe, expect, it } from 'vitest';

type Info = { name: string; type: string; chainId: number | string; mainnet: boolean };
type Spoke = { nativeToken?: string; supportedTokens?: Record<string, { symbol: string; decimals: number; address: string }>; addresses?: Record<string, string> };

const evmChains = Object.entries(baseChainInfo as unknown as Record<string, Info>).filter(([, c]) => c.type === 'EVM');
const spokes = spokeChainConfig as unknown as Record<string, Spoke>;

/** EVM chains Sodax lists that Journear doesn't support: never named, so handled as any chain it doesn't know. */
const NOT_SUPPORTED: readonly number[] = [
  143, // Monad, new in @sodax/types 2.4.0
];
const named = evmChains.filter(([, c]) => !NOT_SUPPORTED.includes(Number(c.chainId)));
/** A chain id no table of Journear's or Sodax's lists: how an unknown chain is handled today. */
const UNKNOWN = 987_654_321;

const EVM = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
const signRequest = (method: string, params: unknown) => {
  const r = parsePortRequest({ v: 1, id: 'r1', method, params });
  if (!r) throw new Error(`bad request ${method}`);
  return r as Parameters<typeof mainnetOfRequest>[0];
};
const txOn = (chainId: number) => signRequest('eth_signTransaction', { tx: { type: '0x2', chainId: `0x${chainId.toString(16)}`, nonce: '0x0', gas: '0x5208', maxFeePerGas: '0x1', maxPriorityFeePerGas: '0x1', to: EVM, value: '0x0', data: '0x' } });
const typedOn = (chainId: number) =>
  signRequest('eth_signTypedData_v4', [
    EVM,
    JSON.stringify({ types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }], Mail: [{ name: 'text', type: 'string' }] }, primaryType: 'Mail', domain: { name: 'X', chainId }, message: { text: 'hi' } }),
  ]);

/** The native coin as Sodax lists it: the supported token at the chain's native token address. */
function sodaxNative(key: string): { symbol: string; decimals: number } | null {
  const s = spokes[key];
  const native = (s?.nativeToken ?? '').toLowerCase();
  const token = Object.values(s?.supportedTokens ?? {}).find((t) => t.address.toLowerCase() === native);
  return token ? { symbol: token.symbol, decimals: token.decimals } : null;
}

describe('the EVM chains Sodax lists', () => {
  it('are fifteen, all mainnets: fourteen named, and Monad not supported', () => {
    expect(evmChains.map(([, c]) => Number(c.chainId)).sort((a, b) => a - b)).toEqual([1, 10, 56, 137, 143, 146, 151, 295, 999, 1890, 4663, 8217, 8453, 42161, 43114]);
    for (const [, c] of evmChains) expect(c.mainnet, c.name).toBe(true);
    expect(named).toHaveLength(14);
    expect(evmChains.filter(([, c]) => NOT_SUPPORTED.includes(Number(c.chainId))).map(([key, c]) => [key, c.name])).toEqual([['monad', 'Monad']]);
  });

  it.each(named.map(([key, c]) => [c.name, key, Number(c.chainId)] as const))('%s is named, as a mainnet, with Sodax’s native coin', (_, key, chainId) => {
    const info = evmChainInfo(chainId);
    expect(info, String(chainId)).not.toBeNull();
    expect(info?.testnet).toBe(false);
    expect(info?.label).toMatch(/ \(mainnet\)$|^[\w ]*Mainnet$/u);
    const native = sodaxNative(key);
    expect(native, key).not.toBeNull();
    expect(info?.nativeSymbol).toBe(native?.symbol);
    // Naming allows nothing.
    expect(isTestEvmChain(chainId)).toBe(false);
  });

  it('Hedera: Sodax counts HBAR in 8 decimals (tinybars, as programs see it); a transaction counts it in 18 (weibars), as the window shows it', () => {
    expect(sodaxNative('hedera')).toEqual({ symbol: 'HBAR', decimals: 8 });
    // Every other EVM chain's native coin has 18 decimals in Sodax's list too.
    for (const [key, c] of evmChains) if (key !== 'hedera') expect(sodaxNative(key)?.decimals, c.name).toBe(18);
    // The window's own units (D922): 18 decimals on every one of them, so nothing is scaled by Sodax's 8; the raw
    // number is in weibars on Hedera and wei on the rest.
    for (const [key, c] of evmChains) {
      const units = evmNativeUnits(Number(c.chainId));
      expect(units.decimals, c.name).toBe(18);
      expect(units.smallest, c.name).toBe(key === 'hedera' ? 'weibars' : 'wei');
    }
  });

  it.each(NOT_SUPPORTED.map((id) => [evmChains.find(([, c]) => Number(c.chainId) === id)?.[1].name ?? String(id), id] as const))(
    '%s, not supported, is handled exactly as a chain Journear doesn’t know',
    (_, chainId) => {
      // Not named: the window says "A network Journear doesn’t know (no. …)" and the coin is "this network’s coin".
      expect(evmChainInfo(chainId)).toBeNull();
      expect(evmChainInfo(UNKNOWN)).toBeNull();
      expect(evmNativeUnits(chainId)).toEqual(evmNativeUnits(UNKNOWN));
      // A test app refuses it: every request on it names a mainnet, as on the unknown chain.
      expect(isTestEvmChain(chainId)).toBe(false);
      expect(mainnetOfRequest(txOn(chainId))).toEqual({ chain: 'evm', chainId });
      expect(mainnetOfRequest(txOn(UNKNOWN))).toEqual({ chain: 'evm', chainId: UNKNOWN });
      expect(mainnetOfRequest(typedOn(chainId))).toEqual({ chain: 'evm', chainId });
      expect(mainnetOfRequest(typedOn(UNKNOWN))).toEqual({ chain: 'evm', chainId: UNKNOWN });
      // Not the mainnet demo's, and no Sodax contract or hub asset of Journear's is on it.
      expect(MAINNET_DEMO_EVM_CHAINS).not.toContain(chainId);
      expect(VERIFIED_CONTRACTS.filter((e) => e.chain.kind === 'evm' && e.chain.chainId === chainId)).toEqual([]);
      const key = evmChains.find(([, c]) => Number(c.chainId) === chainId)![0];
      const listed = [...Object.values(spokes[key]?.addresses ?? {}), ...Object.values(spokes[key]?.supportedTokens ?? {}).map((t) => t.address)].filter((a) => a !== '');
      expect(listed.length).toBeGreaterThan(0);
      for (const a of listed) expect(verifiedContract({ kind: 'evm', chainId }, a), a).toBeNull();
      expect(SODAX_HUB_ASSETS.map((h) => SODAX_NETWORKS.find((n) => n.id === h.network)).filter((n) => n?.kind === 'evm' && n.chainId === chainId)).toEqual([]);
    },
  );

  it('the mainnet demo may only ever sign on Base and Arbitrum (Arbitrum once its review is signed)', () => {
    expect(MAINNET_DEMO_EVM_CHAINS).toEqual([8453, 42161]);
  });
});
