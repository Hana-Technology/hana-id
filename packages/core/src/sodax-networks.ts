// Sodax's spoke networks (simpler approvals piece 6, piece F): one row per network a Sodax deposit can be made on, with
// the facts the shared reader (sodax-deposit.ts) binds a deposit to. Pinned data built into the popup's bundle, from
// @sodax/sdk 2.2.0's packaged config and checked against the chain (the hub asset manager on Sonic answers
// `spokeAssetManager(relayChainId)` with the row's asset manager): a code release changes it, never D1, the API or a
// chain. A network that isn't here is not Sodax's, whatever a request says.
//
// SECURITY: a network's relay id is what its users' hub wallets derive from and what a swap's source and destination
// name, so a wrong relay id is someone else's hub wallet. Each row is matched by its own chain id (EVM) or network
// passphrase (Stellar), chain identifier (Sui) or genesis hash (Solana) together with its asset manager: several EVM
// networks share one asset manager address. Which networks a caller reads is its listing's choice (sodax-deposit.ts SodaxAssetListing): a network its listing doesn't
// have is, for that caller, not a Sodax destination at all. Adding a row changes nothing for a caller whose listing
// doesn't name it. The table's invariants (unique ids, names, chain ids and relay ids; one Stellar network; each vault
// member on a row) are checked when sodax-deposit.ts loads, and by test/sodax-networks.test.ts.
import { STELLAR_MAINNET_PASSPHRASE } from './networks.ts';
import { SOLANA_MAINNET_GENESIS_HASH } from './solana/codec.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER } from './sui/codec.ts';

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
  // there (`0xa17a…f922`) is version 1's, where the types live, which no deposit calls.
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
  // Solana mainnet (piece M6b; a payout network only before it). Read 2026-12-18 about 09:00 to 10:00 UTC from two
  // providers (PublicNode and the Solana Foundation, agreeing at about slot 482,921,900; the M6 plan): the asset manager
  // and the connection are upgradeable programs whose program-data accounts are the loader's addresses for them; the
  // asset manager's config (seed "config-seed") names hub chain 146, the hub asset manager below and the connection
  // program; the connection's config (seed "config") names chain id 1. The vaults and the authority are the program's
  // addresses for their seeds ("vault_native", "vault_seed" and the mint, "dapp_authority"); a test derives every one of
  // them again offline. Every recorded deposit (sodax-solana-deposits.json) passes exactly these accounts. Sodax's SDK
  // names the same programs; its rate-limit program id is an older, closed one, and no deposit names a rate-limit
  // account. Nothing calls the Solana reader yet.
  {
    id: 'solana',
    name: 'Solana',
    kind: 'solana',
    genesisHash: SOLANA_MAINNET_GENESIS_HASH,
    relayChainId: 1,
    assetManager: { program: 'AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH', programData: 'xQdZRWaGxWURHguoFfGUUUkssR2Zf1noEi5Z1Na6sWz' },
    connection: { program: 'GxS8i6D9qQjbSeniD487CnomUxU2pXt6V8P96T6MkUXB', programData: 'FoiTEQ29B13yZSrBQoBW7V75dSWUbmL6kjnsTi6BGNUL', config: '4sjRmizKHuBhaYihu4Lsn9ia7JQ9BBw1VcBDLA1vVYms' },
    config: '5FnNTHFrcZGmbNtzVCBexxY5LEFYJY93C2xrLRsRyBkL',
    nativeVault: 'FRNR8SpqXU3YL7FAeVqBf9vqU2An4SxS2pGYxXCrV4aY',
    authority: 'B4wh2vvHgECtjH2spudaAomrykzJejZNkW922ctB1Uch',
    // By mint: Circle's USDC (a classic Token account for the mint, owned by the config).
    tokenVaults: { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: '28MrCrLHN8aoQd4KLX6dsqYxNZ6XxbZTeGb4a6bqBvhg' },
    hub: { chainId: 146, assetManager: '0x60c5681bD1DB4e50735c4cA3386005A4BA4937C0' },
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
/**
 * Solana mainnet's Sodax accounts, every one a base58 address. A deposit (`transfer`) names exactly eleven of them in a
 * fixed order (sodax-deposit.ts readSodaxSolanaDeposit); the program-data accounts are what the upgrade check reads.
 */
export interface SodaxSolanaNetwork extends SodaxNetworkFacts {
  readonly kind: 'solana';
  /** Solana mainnet's genesis hash (SOLANA_MAINNET_GENESIS_HASH). */
  readonly genesisHash: string;
  /** The asset manager (the program a deposit calls) and its program-data account (where its code lives). */
  readonly assetManager: { readonly program: string; readonly programData: string };
  /** Sodax's connection (its message layer on Solana), its program-data account and its config (seed "config"). */
  readonly connection: { readonly program: string; readonly programData: string; readonly config: string };
  /** The asset manager's config (seed "config-seed"): where its hub chain, hub asset manager and connection are stored. */
  readonly config: string;
  /** The SOL vault (seed "vault_native"). */
  readonly nativeVault: string;
  /** The asset manager's authority (seed "dapp_authority"). */
  readonly authority: string;
  /** Each listed mint's token vault (seeds "vault_seed" and the mint): a token deposit goes there. */
  readonly tokenVaults: Readonly<Record<string, string>>;
  /** What the asset manager hands the connection: the hub chain and the hub asset manager on it (EIP-55). */
  readonly hub: { readonly chainId: 146; readonly assetManager: string };
}
export type SodaxNetwork = SodaxEvmNetwork | SodaxStellarNetwork | SodaxSuiNetwork | SodaxSolanaNetwork;

/** One row frozen whole: its nested records too. */
function frozenRow(r: (typeof ROWS)[number]): SodaxNetwork {
  switch (r.kind) {
    case 'evm':
    case 'stellar':
      return Object.freeze({ ...r });
    case 'sui':
      return Object.freeze({ ...r, assetManager: Object.freeze({ ...r.assetManager }), config: Object.freeze({ ...r.config }), connection: Object.freeze({ ...r.connection }) });
    case 'solana':
      return Object.freeze({
        ...r,
        assetManager: Object.freeze({ ...r.assetManager }),
        connection: Object.freeze({ ...r.connection }),
        tokenVaults: Object.freeze({ ...r.tokenVaults }),
        hub: Object.freeze({ ...r.hub }),
      });
  }
}

/** Every Sodax network Journear knows, in a fixed order (Base, Stellar, Arbitrum, Optimism, Polygon, BNB Chain, Avalanche, Ethereum, Sui, Solana). */
export const SODAX_NETWORKS: readonly SodaxNetwork[] = Object.freeze(ROWS.map(frozenRow));

/** What the upgrade check pins of one upgradeable program's program-data account. */
export interface SodaxSolanaProgramPin {
  /**
   * The account's first 45 bytes, hex: the loader's kind (u32le 3, "program data"), the slot the code was last
   * deployed in (u64le) and the upgrade authority (an option: 1 and 32 bytes; 0 once frozen). Any upgrade moves the slot.
   */
  readonly head: string;
  /** The account's whole size in bytes: those 45 and the code. */
  readonly size: number;
}

// The same as the M6 plan's reading that morning.
/**
 * Solana mainnet's upgrade pins (the upgrade check, solana/sodax-gate.ts): what the reviewed code and configuration of
 * the Solana row above were when Journear read them. Read 2026-12-18 about 10:00 UTC from PublicNode and the Solana
 * Foundation, agreeing at about slot 482,964,390 (recorded: test/fixtures/sodax-solana-gate-runs.json):
 * - the asset manager's code last deployed in slot 423,546,071, 531,720 bytes of code; the connection's in slot
 *   462,390,283, 288,680 bytes; both upgradeable by `5eJYXYhqxsTgBZmp7CJkoBQpRe2bEWnQZdT3iwaqh715` (vault 0 of Sodax's
 *   2-of-3 Squads multisig);
 * - the asset manager's config, all 219 bytes: its owner (that vault), hub chain 146, the hub asset manager, the
 *   connection program, the rate-limit program and its config, its bump, the proposed owner (that vault) and the
 *   minimum rent (1,000,000 lamports). No field moves with a deposit.
 * A new pin is a new review: these change only with the reviewed entries.
 */
export const SODAX_SOLANA_UPGRADE_PINS = Object.freeze({
  assetManager: Object.freeze({ head: '03000000d7cc3e19000000000144fd12ff83ba7ca356d418a76d5e75582fb4ff90d0439b4410a933a4920427bc', size: 531_765 } satisfies SodaxSolanaProgramPin),
  connection: Object.freeze({ head: '030000000b848f1b000000000144fd12ff83ba7ca356d418a76d5e75582fb4ff90d0439b4410a933a4920427bc', size: 288_725 } satisfies SodaxSolanaProgramPin),
  /** The asset manager's config: its size and the sha256 of all of it. */
  config: Object.freeze({ size: 219, sha256: '343b38dc6eda14e8d302a410eae1eef5005794252019aed9ada65dfdce6ce8b9' }),
});

// Solana was a payout-only network before plan piece M6b.
/** A network a swap or bridge may deliver to: every Sodax network (Solana included). */
export type SodaxDestination = SodaxNetwork;
/**
 * Sodax's hub, Sonic mainnet, as the network a swap pays out on (a payout on Sonic itself): not a spoke network, so not
 * in the table. An intent names it by the hub's own id, 146 (also Sonic's chain id), and the Intents contract pays such
 * an output straight to the address on Sonic. A reader takes it only for a caller whose listing has a `hub` member
 * (sodax-deposit.ts); for any other caller 146 is a chain it doesn't list.
 */
export const SODAX_HUB_DESTINATION = Object.freeze({ name: 'Sonic', relayChainId: 146 } as const);
/** A destination's name ("On {name}", "Receiver on {name}"): a spoke network's, or Sonic, the hub's own. */
export type SodaxDestinationName = SodaxNetworkName | typeof SODAX_HUB_DESTINATION.name;

/** One spoke member of a Sodax bridge vault: a network's hub asset for the vault's token, and that token's decimals there. */
export interface SodaxVaultMember {
  readonly network: SodaxNetworkId;
  readonly hubAsset: string;
  /** The spoke token's decimals: what an amount on that network is in. */
  readonly decimals: number;
}
/** One member of Sodax's sodaUSDC vault: a network's USDC hub asset, and the decimals of USDC on that network. */
export type SodaxUsdcVaultMember = SodaxVaultMember;

// The later networks: plan piece F4.
/**
 * The sodaUSDC vault's members the USDC bridge may move between (from @sodax/sdk 2.2.0's packaged config; the vault's
 * `tokenInfo` on Sonic lists each, with no deposit or withdrawal fee; Arbitrum's and the later networks' read 2026-12-16 UTC,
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
  // Solana (piece M6b; a payout member before it, read 2026-12-16 about 16:30 UTC, both Sonic providers: the hub's
  // `assetInfo` names Circle's USDC mint, and the vault lists it with no deposit or withdrawal fee; Circle's page
  // checked by the Tech Lead on 2026-12-18). From @sodax/types 2.4.0's packaged config.
  Object.freeze({ network: 'solana', hubAsset: '0xC3f020057510ffE10Ceb882e1B48238b43d78a5e', decimals: 6 }),
] as const);

/** A Sodax bridge vault's member on the hub itself: a token on Sonic that the vault takes as it is, and its decimals. */
export interface SodaxVaultHubMember {
  /** The token's own address on Sonic, EIP-55: what the vault's `withdraw` names and what pays out. */
  readonly hubAsset: string;
  readonly decimals: number;
}
/** The sodaUSDC vault's member on the hub itself: a token on Sonic that the vault takes as it is, and its decimals. */
export type SodaxUsdcVaultHubMember = SodaxVaultHubMember;

/**
 * The sodaUSDC vault's member on Sonic itself: Sonic's own USDC (Circle's; sodax-sonic.ts SODAX_SONIC_TOKENS lists it),
 * which the vault holds directly, with no hub asset in front of it. Kept apart from the spoke members: it is on no
 * spoke network, nothing deposits it on a spoke, and a bridge delivers it only for a caller whose listing's `hub`
 * member lists it (sodax-deposit.ts). The vault's `tokenInfo` for it, read 2026-12-21 from both Sonic providers
 * (test/fixtures/sodax-sonic-vault-reads.json): 6 decimals, supported, no deposit or withdrawal fee, and a cap of
 * 1,000,000 USDC on what the vault holds of it in total (not on one deposit; about 962,957 USDC of room then).
 */
export const SODAX_USDC_VAULT_HUB_MEMBER: SodaxUsdcVaultHubMember = Object.freeze({ hubAsset: '0x29219dd400f2Bf60E5a23d13Be72B486D4038894', decimals: 6 });

/**
 * The sodaUSDT vault's members the USDT bridge may move between: Base's and Arbitrum's USDT hub assets, 6 decimals each.
 * Read 2026-12-21 at Sonic block 84,405,578 from both Sonic providers (test/fixtures/sodax-usdt-vault-reads.json): the
 * vault's `tokenInfo` lists each as supported with no deposit or withdrawal fee, and the hub asset manager's
 * `assetInfo` names Base's USDT (relay 30, 0xfde4C96c…9bb2) and Arbitrum's (relay 23, 0xFd086bC7…Cbb9) back; each as
 * @sodax/types 2.4.0 lists it. The vault has 16 more members; none is listed: not networks the bridge reads USDT on
 * (BNB Chain's is 18 decimals), and a member not listed here is no bridge destination. Stellar has none.
 */
export const SODAX_USDT_VAULT_MEMBERS: readonly SodaxVaultMember[] = Object.freeze([
  Object.freeze({ network: 'base', hubAsset: '0x23889bD0e8E718D47a72FdD8B82DA39ec856240F', decimals: 6 }),
  Object.freeze({ network: 'arbitrum', hubAsset: '0x3C0a80C6a1110fC80309382b3989eC626c135eE9', decimals: 6 }),
] as const);

/**
 * The sodaUSDT vault's member on Sonic itself: Sonic's USDT (sodax-sonic.ts SODAX_SONIC_TOKENS lists it; bridged, from
 * Sonic Labs' page, which names no issuer), which the vault holds directly. As for USDC, a bridge delivers it only for a caller
 * whose listing's `hub` member lists it, and that same listing is what lets any USDT bridge be read
 * (sodax-deposit.ts). The vault's `tokenInfo` for it, read 2026-12-21 (the same reads): 6 decimals, supported, no fee,
 * and a cap of 500,000 USDT on what the vault holds of it in total (about 493,739 USDT of room then).
 */
export const SODAX_USDT_VAULT_HUB_MEMBER: SodaxVaultHubMember = Object.freeze({ hubAsset: '0x6047828dc181963ba44974801FF68e538dA5eaF9', decimals: 6 });

/** One of Sodax's bridge vaults on Sonic: the token it bridges, the vault, its spoke members and its member on Sonic. */
export interface SodaxBridgeVault {
  readonly symbol: 'USDC' | 'USDT';
  /** The vault's proxy on Sonic, EIP-55: the spender, `deposit` target and `withdraw` target of every one of its bridges. */
  readonly vault: string;
  readonly members: readonly SodaxVaultMember[];
  readonly hubMember: SodaxVaultHubMember;
}

/**
 * Sodax's bridge vaults, one row each. Both run the same implementation (0xba5208c1…bbee8) under the same owner
 * (Sodax's Safe on Sonic), at their own proxies. A bridge's source member picks its row, and every later call is
 * bound to that row's vault and members: nothing crosses vaults. The USDC row is read for every caller; the USDT row
 * only for a caller whose listing's `hub` member lists Sonic's USDT (sodax-deposit.ts).
 */
export const SODAX_BRIDGE_VAULTS: readonly SodaxBridgeVault[] = Object.freeze([
  Object.freeze({ symbol: 'USDC', vault: '0xAbbb91c0617090F0028BDC27597Cd0D038F3A833', members: SODAX_USDC_VAULT_MEMBERS, hubMember: SODAX_USDC_VAULT_HUB_MEMBER }),
  Object.freeze({ symbol: 'USDT', vault: '0xbDf1F453FCB61424011BBDDCB96cFDB30f3Fe876', members: SODAX_USDT_VAULT_MEMBERS, hubMember: SODAX_USDT_VAULT_HUB_MEMBER }),
] as const);
