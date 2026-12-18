// Frozen copy of the Sodax network table before piece M6b (Solana as a Sodax source network), at f05427321, for
// test/sodax-m6b-differential.test.ts. Unchanged but for its imports, re-pointed to src/. Never edit.
// Sodax's spoke networks (simpler approvals piece 6, piece F): one row per network a Sodax deposit can be made on, with
// the facts the shared reader (sodax-deposit.ts) binds a deposit to. Pinned data built into the popup's bundle, from
// @sodax/sdk 2.2.0's packaged config and checked against the chain (the hub asset manager on Sonic answers
// `spokeAssetManager(relayChainId)` with the row's asset manager): a code release changes it, never D1, the API or a
// chain. A network that isn't here is not Sodax's, whatever a request says.
//
// SECURITY: a network's relay id is what its users' hub wallets derive from and what a swap's source and destination
// name, so a wrong relay id is someone else's hub wallet. Each row is matched by its own chain id (EVM) or network
// passphrase (Stellar) or chain identifier (Sui) together with its asset manager: several EVM networks share one asset
// manager address. Which
// networks a caller reads is its listing's choice (sodax-deposit.ts SodaxAssetListing): a network its listing doesn't
// have is, for that caller, not a Sodax destination at all. Adding a row changes nothing for a caller whose listing
// doesn't name it. The table's invariants (unique ids, names, chain ids and relay ids; one Stellar network; each vault
// member on a row) are checked when sodax-deposit.ts loads, and by test/sodax-networks.test.ts.
import { STELLAR_MAINNET_PASSPHRASE } from '../../src/networks.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER } from '../../src/sui/codec.ts';

const ROWS = [
  { id: 'base', name: 'Base', kind: 'evm', chainId: 8453, relayChainId: 30, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
  { id: 'stellar', name: 'Stellar', kind: 'stellar', networkPassphrase: STELLAR_MAINNET_PASSPHRASE, relayChainId: 27, assetManager: 'CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3' },
  // Read 2026-12-16 (UTC) from two providers of Arbitrum and of Sonic: the hub asset manager answers
  // `spokeAssetManager(23)` with this asset manager, which answers `hubChainId()` 146; Base's address, on chain 42161.
  { id: 'arbitrum', name: 'Arbitrum', kind: 'evm', chainId: 42161, relayChainId: 23, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
  // Piece F4, read 2026-12-16 at about 20:40 UTC from two providers of each network and of Sonic (both agreeing): the
  // hub asset manager answers `spokeAssetManager(relay id)` with each row's asset manager, which answers `hubChainId()`
  // 146. Optimism, Polygon and BNB Chain use Base's address; Avalanche and Ethereum their own.
  { id: 'optimism', name: 'Optimism', kind: 'evm', chainId: 10, relayChainId: 24, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
  { id: 'polygon', name: 'Polygon', kind: 'evm', chainId: 137, relayChainId: 5, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
  { id: 'bnb', name: 'BNB Chain', kind: 'evm', chainId: 56, relayChainId: 4, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
  { id: 'avalanche', name: 'Avalanche', kind: 'evm', chainId: 43114, relayChainId: 6, assetManager: '0x5bDD1E1C5173F4c912cC919742FB94A55ECfaf86' },
  { id: 'ethereum', name: 'Ethereum', kind: 'evm', chainId: 1, relayChainId: 2, assetManager: '0x39E77f86C1B1f3fbAb362A82b49D2E86C09659B4' },
  // Sui mainnet (piece M5b; a payout network only before it). Read 2026-12-17 about 07:30 to 08:00 UTC from two
  // providers (Suiet's JSON-RPC and Mysten's GraphQL, agreeing; the M5 plan): the Config object is shared at 515,353,333
  // with `latest_package_id` the package below (version 11, immutable), `hub_nid` 146 and `hub_asset_manager` the hub
  // asset manager on Sonic; the connection State is shared at 515,353,329. Every recorded deposit (sodax-sui-deposits.json)
  // passes exactly these two objects, mutable. @sodax/sdk 2.4.0's config names the same Config and State; its package id
  // there (`0xa17a…f922`) is version 1's, where the types live, which no deposit calls. Nothing calls the Sui reader yet.
  {
    id: 'sui',
    name: 'Sui',
    kind: 'sui',
    chainIdentifier: SUI_MAINNET_CHAIN_IDENTIFIER,
    relayChainId: 21,
    assetManager: { package: '0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72', module: 'asset_manager', function: 'transfer' },
    config: { objectId: '0xcb7346339340b7f8dea40fcafb70721dc2fcfa7e8626a89fd954d46c1f928b61', initialSharedVersion: 515_353_333n },
    connection: { objectId: '0x3ee76d13909ac58ae13baab4c9be5a5142818d9a387aed641825e5d4356969bf', initialSharedVersion: 515_353_329n },
  },
] as const;

/** How the code names a Sodax network: its row's `id` (the upgrade watch's record and the reviewed entries use it too). */
export type SodaxNetworkId = (typeof ROWS)[number]['id'];
/** A Sodax network's name as the window shows it ("On {name}", "Move USDC to {name}"). */
export type SodaxNetworkName = (typeof ROWS)[number]['name'];

interface SodaxNetworkFacts {
  readonly id: SodaxNetworkId;
  readonly name: SodaxNetworkName;
  /** Sodax's relay id for the network: what a user's hub wallet derives from, and what an intent's chains name. */
  readonly relayChainId: number;
}
export interface SodaxEvmNetwork extends SodaxNetworkFacts {
  readonly kind: 'evm';
  readonly chainId: number;
  /** Sodax's spoke asset manager on the network, EIP-55. */
  readonly assetManager: string;
}
export interface SodaxStellarNetwork extends SodaxNetworkFacts {
  readonly kind: 'stellar';
  readonly networkPassphrase: string;
  /** Sodax's spoke asset manager on the network, a contract (C…). */
  readonly assetManager: string;
}
/** A shared object a Sui deposit must pass, named exactly: its id and the version it was first shared at. */
export interface SodaxSuiSharedObject {
  /** "0x" and 64 lowercase hex characters. */
  readonly objectId: string;
  readonly initialSharedVersion: bigint;
}
export interface SodaxSuiNetwork extends SodaxNetworkFacts {
  readonly kind: 'sui';
  /** Sui mainnet's chain identifier (base58 of the genesis checkpoint digest). */
  readonly chainIdentifier: string;
  /**
   * The one reviewed package (immutable: an upgrade publishes a new id, which is not this one), with the module and
   * function of the deposit. "0x" and 64 lowercase hex characters.
   */
  readonly assetManager: { readonly package: string; readonly module: 'asset_manager'; readonly function: 'transfer' };
  /** The asset manager's `Config` (where its hub chain and hub asset manager are stored), passed `&mut`. */
  readonly config: SodaxSuiSharedObject;
  /** The connection's `State` (Sodax's message layer on Sui), passed `&mut`. */
  readonly connection: SodaxSuiSharedObject;
}
export type SodaxNetwork = SodaxEvmNetwork | SodaxStellarNetwork | SodaxSuiNetwork;

/** Every Sodax network Journear knows, in a fixed order (Base, Stellar, Arbitrum, Optimism, Polygon, BNB Chain, Avalanche, Ethereum, Sui). */
export const SODAX_NETWORKS: readonly SodaxNetwork[] = Object.freeze(
  ROWS.map((r) => Object.freeze(r.kind === 'sui' ? { ...r, assetManager: Object.freeze({ ...r.assetManager }), config: Object.freeze({ ...r.config }), connection: Object.freeze({ ...r.connection }) } : { ...r }) as SodaxNetwork),
);

/**
 * Sodax's networks a swap or bridge may pay out on but that no deposit is read from (stage A1 of Solana and Sui
 * mainnet; Sui became a spoke network above in piece M5b): Journear reads where a swap or bridge delivers on them,
 * never a transaction signed on them. Relay ids from @sodax/types 2.4.0's `RelayChainIdMap`. They have no asset manager
 * here and no reviewed entries: the reviewed program calls and the upgrade watch never read this table.
 */
const PAYOUT_ROWS = [{ id: 'solana', name: 'Solana', kind: 'solana', relayChainId: 1 }] as const;

/** How the code names a payout-only network (PAYOUT_ROWS). */
export type SodaxPayoutNetworkId = (typeof PAYOUT_ROWS)[number]['id'];
/** A payout-only network's name as the window shows it ("Receiver on {name}"). */
export type SodaxPayoutNetworkName = (typeof PAYOUT_ROWS)[number]['name'];

/**
 * A network a swap or bridge pays out on and nothing is read from. The recipient is Sodax's `encodeAddress` of the
 * address: on Solana the 32 bytes of the public key.
 */
export interface SodaxPayoutNetwork {
  readonly id: SodaxPayoutNetworkId;
  readonly name: SodaxPayoutNetworkName;
  readonly kind: 'solana';
  /** Sodax's relay id for the network: what an intent's destination names. */
  readonly relayChainId: number;
}

/** Solana (relay id 1). */
export const SODAX_PAYOUT_NETWORKS: readonly SodaxPayoutNetwork[] = Object.freeze(PAYOUT_ROWS.map((r) => Object.freeze({ ...r }) as SodaxPayoutNetwork));

/** A network a swap or bridge may deliver to: one of Sodax's spoke networks, or a payout-only one. */
export type SodaxDestination = SodaxNetwork | SodaxPayoutNetwork;
/** A destination's name ("On {name}", "Receiver on {name}"). */
export type SodaxDestinationName = SodaxNetworkName | SodaxPayoutNetworkName;

/** One member of Sodax's sodaUSDC vault: a network's USDC hub asset, and the decimals of USDC on that network. */
export interface SodaxUsdcVaultMember {
  readonly network: SodaxNetworkId;
  readonly hubAsset: string;
  /** The spoke token's decimals: what an amount on that network is in. */
  readonly decimals: number;
}

/**
 * The sodaUSDC vault's members the USDC bridge may move between (from @sodax/sdk 2.2.0's packaged config; the vault's
 * `tokenInfo` on Sonic lists each, with no deposit or withdrawal fee; Arbitrum's and piece F4's read 2026-12-16 UTC,
 * both Sonic providers). A bridge moves from one listed member to another.
 */
export const SODAX_USDC_VAULT_MEMBERS: readonly SodaxUsdcVaultMember[] = Object.freeze([
  Object.freeze({ network: 'base', hubAsset: '0x72E852545B024ddCbc5b70C1bCBDAA025164259C', decimals: 6 }),
  Object.freeze({ network: 'stellar', hubAsset: '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2', decimals: 7 }),
  Object.freeze({ network: 'arbitrum', hubAsset: '0xdB7BdA65c3a1C51D64dC4444e418684677334109', decimals: 6 }),
  // Piece F4 (read 2026-12-16 about 20:40 UTC, both Sonic providers: supported, no deposit or withdrawal fee). BNB Chain
  // has none: its USDC is Binance-Peg's, not Circle's, and is not listed (D1131 point 3).
  Object.freeze({ network: 'optimism', hubAsset: '0xb7C213CbD24967dE9838fa014668FDDB338f724B', decimals: 6 }),
  Object.freeze({ network: 'polygon', hubAsset: '0xa36893ba308b332FDEbfa95916D1dF3a2e3CF8B3', decimals: 6 }),
  Object.freeze({ network: 'avalanche', hubAsset: '0x41abF4B1559FF709Ef8150079BcB26DB1Fffd117', decimals: 6 }),
  Object.freeze({ network: 'ethereum', hubAsset: '0x46BD0cE9b2b455ac4377cD142eCB8B719715197D', decimals: 6 }),
  // Sui (piece M5b; a payout member before it, read 2026-12-16 about 16:30 UTC, both Sonic providers: the hub's
  // `assetInfo` names Sui's USDC coin type, and the vault lists it with no deposit or withdrawal fee). From @sodax/types
  // 2.4.0's packaged config.
  Object.freeze({ network: 'sui', hubAsset: '0x5635369c8a29A081d26C2e9e28012FCa548BA0Cb', decimals: 6 }),
] as const);

/** A sodaUSDC vault member on a payout-only network: the bridge may deliver there, never take a deposit from there. */
export interface SodaxUsdcVaultPayoutMember {
  readonly network: SodaxPayoutNetworkId;
  readonly hubAsset: string;
  /** The spoke token's decimals: what an amount delivered on that network is in. */
  readonly decimals: number;
}

/**
 * The sodaUSDC vault's member on Solana (stage A1): USDC, 6 decimals. From @sodax/types 2.4.0's packaged config (not
 * yet checked against Circle's page by a person); the hub's `assetInfo` names exactly this spoke token, and the vault
 * lists it as supported with no deposit or withdrawal fee (both Sonic providers, 2026-12-16 about 16:30 UTC). Kept
 * apart from SODAX_USDC_VAULT_MEMBERS, which the reviewed program calls' entries are built from: it changes no entry.
 * (Sui's member moved to SODAX_USDC_VAULT_MEMBERS in piece M5b.)
 */
export const SODAX_USDC_VAULT_PAYOUT_MEMBERS: readonly SodaxUsdcVaultPayoutMember[] = Object.freeze([
  Object.freeze({ network: 'solana', hubAsset: '0xC3f020057510ffE10Ceb882e1B48238b43d78a5e', decimals: 6 }),
] as const);
