// The mainnet demo's listing as it was before Arbitrum joined it (piece F3): MAINNET_DEMO with Base as its one EVM
// network, and Stellar. For the tests that compare today's reader and demo with the frozen copies made before Arbitrum
// (sodax-before-f1/, mainnet-demo-before-reader.ts): on Base and Stellar nothing may change.
import { type DemoEvmChain, MAINNET_DEMO } from '../src/mainnet-demo.ts';

export const BASE_AND_STELLAR_DEMO: typeof MAINNET_DEMO = Object.freeze({
  ...MAINNET_DEMO,
  // The old reader uses this array to decide which destinations exist. Sui was not a spoke then.
  sodaxBridge: Object.freeze({ ...MAINNET_DEMO.sodaxBridge, usdc: MAINNET_DEMO.sodaxBridge.usdc.filter((m) => m.chain !== 'sui') }),
  evm: Object.freeze({ 8453: MAINNET_DEMO.evm[8453] as DemoEvmChain }) as Readonly<Record<number, DemoEvmChain>>,
});
