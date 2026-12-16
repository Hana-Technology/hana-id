// Sodax's spoke networks (simpler approvals piece 6, piece F): one row per network a Sodax deposit can be made on, with
// the facts the shared reader (sodax-deposit.ts) binds a deposit to. Pinned data built into the popup's bundle, from
// @sodax/sdk 2.2.0's packaged config and checked against the chain (the hub asset manager on Sonic answers
// `spokeAssetManager(relayChainId)` with the row's asset manager): a code release changes it, never D1, the API or a
// chain. A network that isn't here is not Sodax's, whatever a request says.
//
// SECURITY: a network's relay id is what its users' hub wallets derive from and what a swap's source and destination
// name, so a wrong relay id is someone else's hub wallet. Each row is matched by its own chain id (EVM) or network
// passphrase (Stellar) together with its asset manager: several EVM networks share one asset manager address. Which
// networks a caller reads is its listing's choice (sodax-deposit.ts SodaxAssetListing): a network its listing doesn't
// have is, for that caller, not a Sodax destination at all. Adding a row changes nothing for a caller whose listing
// doesn't name it. The table's invariants (unique ids, names, chain ids and relay ids; one Stellar network; each vault
// member on a row) are checked when sodax-deposit.ts loads, and by test/sodax-networks.test.ts.
import { STELLAR_MAINNET_PASSPHRASE } from './networks.ts';

const ROWS = [
  { id: 'base', name: 'Base', kind: 'evm', chainId: 8453, relayChainId: 30, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
  { id: 'stellar', name: 'Stellar', kind: 'stellar', networkPassphrase: STELLAR_MAINNET_PASSPHRASE, relayChainId: 27, assetManager: 'CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3' },
  // Read 2026-12-16 (UTC) from two providers of Arbitrum and of Sonic: the hub asset manager answers
  // `spokeAssetManager(23)` with this asset manager, which answers `hubChainId()` 146; Base's address, on chain 42161.
  { id: 'arbitrum', name: 'Arbitrum', kind: 'evm', chainId: 42161, relayChainId: 23, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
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
export type SodaxNetwork = SodaxEvmNetwork | SodaxStellarNetwork;

/** Every Sodax network Journear knows, in a fixed order (Base, Stellar, then Arbitrum). */
export const SODAX_NETWORKS: readonly SodaxNetwork[] = Object.freeze(ROWS.map((r) => Object.freeze({ ...r }) as SodaxNetwork));

/** One member of Sodax's sodaUSDC vault: a network's USDC hub asset, and the decimals of USDC on that network. */
export interface SodaxUsdcVaultMember {
  readonly network: SodaxNetworkId;
  readonly hubAsset: string;
  /** The spoke token's decimals: what an amount on that network is in. */
  readonly decimals: number;
}

/**
 * The sodaUSDC vault's members the USDC bridge may move between (from @sodax/sdk 2.2.0's packaged config; the vault's
 * `tokenInfo` on Sonic lists each, with no deposit or withdrawal fee; Arbitrum's read 2026-12-16 UTC, both Sonic
 * providers). A bridge moves from one listed member to another.
 */
export const SODAX_USDC_VAULT_MEMBERS: readonly SodaxUsdcVaultMember[] = Object.freeze([
  Object.freeze({ network: 'base', hubAsset: '0x72E852545B024ddCbc5b70C1bCBDAA025164259C', decimals: 6 }),
  Object.freeze({ network: 'stellar', hubAsset: '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2', decimals: 7 }),
  Object.freeze({ network: 'arbitrum', hubAsset: '0xdB7BdA65c3a1C51D64dC4444e418684677334109', decimals: 6 }),
] as const);
