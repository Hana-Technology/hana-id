// The mainnet demo's constants (D428, D429) that the API Worker and the auth host need without the rest of core (no
// imports, so `@hana-id/core/demo-config` adds nothing else to a bundle). The valuation that uses them is
// `@hana-id/core/mainnet-demo`; the partner client's chain check is networks.ts.

/**
 * The EVM mainnets a `pk_test_` app with Hana's mainnet demo on may sign for: Base and Arbitrum (42161), under the same
 * cap and checks, and Sonic (MAINNET_DEMO_SONIC_CHAIN_ID) only under its switch (mainnetDemoEvmChains). Stellar's public
 * network is the other one. Every other mainnet is refused.
 */
export const MAINNET_DEMO_EVM_CHAINS: readonly number[] = Object.freeze([8453, 42161]);

/**
 * Sonic mainnet. Signed on under the demo only with the one Sonic switch: the build's `evm.mainnet.preview` names it
 * (so the window can preview it) and the SDK is MAINNET_DEMO_SONIC_SDK_MIN or later (core mainnet-demo.ts
 * mainnetDemoSonicOn); the API takes its event only where the env's manifest names it there (`MAINNET_DEMO_SONIC`).
 */
export const MAINNET_DEMO_SONIC_CHAIN_ID = 146;

/** MAINNET_DEMO_EVM_CHAINS with Sonic, under its switch. */
export const MAINNET_DEMO_EVM_CHAINS_WITH_SONIC: readonly number[] = Object.freeze([...MAINNET_DEMO_EVM_CHAINS, MAINNET_DEMO_SONIC_CHAIN_ID]);

/** The EVM mainnets the demo signs on: with Sonic only for exactly `true` (the switch's answer). */
export const mainnetDemoEvmChains = (sonic: boolean | undefined): readonly number[] => (sonic === true ? MAINNET_DEMO_EVM_CHAINS_WITH_SONIC : MAINNET_DEMO_EVM_CHAINS);

/**
 * The first SDK version whose `mainnetDemo` event check takes Arbitrum (42161) in `evmChains`. An older SDK's check
 * takes at most one chain, Base, and drops the whole event when it names another (so the demo would be off for it, on
 * Base too). The vault names Arbitrum only to an SDK whose `hana:hello` names this version or later.
 */
export const MAINNET_DEMO_ARBITRUM_SDK_MIN = '0.9.0';

/**
 * The first SDK version whose `mainnetDemoPrices` event check takes SOL and SUI in the book. An older SDK's check takes
 * exactly ETH, XLM, USDC and EURC and drops any other book, so the vault sends it the four-asset view instead
 * (mainnetDemoPricesForSdk). The whole book also needs MAINNET_DEMO_SONIC_SDK_MIN.
 */
export const MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN = '0.10.0';

// Sonic mainnet (146): the vault signs on it only under the Sonic switch (MAINNET_DEMO_EVM_CHAINS_WITH_SONIC).

/**
 * The first SDK version whose checks take Sonic: 146 in the `mainnetDemo` event's `evmChains`
 * (MAINNET_DEMO_SDK_EVM_CHAINS), and S and USDT in the `mainnetDemoPrices` book (the whole book, eight assets). The
 * vault names 146 and sends the whole book only to an SDK whose `hana:hello` names this version or later; an older
 * one's check drops an event naming 146 and a book with assets it doesn't know.
 */
export const MAINNET_DEMO_SONIC_SDK_MIN = '0.10.0';

/**
 * The EVM mainnets this SDK's `mainnetDemo` event check takes: MAINNET_DEMO_EVM_CHAINS and Sonic (146). Wider than
 * the vault's list on purpose, so an SDK released now keeps the event once the vault names 146; the vault still
 * decides every request.
 */
export const MAINNET_DEMO_SDK_EVM_CHAINS: readonly number[] = Object.freeze([8453, 42161, 146]);

/** The mainnet demo's per-transaction cap in USD micros, fee included: $9.99 (the user: "limit funds to <$10"). */
export const MAINNET_DEMO_TX_CAP_USD_MICROS = 9_990_000n;

/** Stellar's public network passphrase (networks.ts STELLAR_MAINNET_PASSPHRASE, the same string; tested). */
export const MAINNET_DEMO_STELLAR_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

/** `POST /v1/mainnet-demo/events`: the vault's report of one mainnet demo signature. */
export const MAINNET_DEMO_EVENTS_ENDPOINT = '/v1/mainnet-demo/events';
