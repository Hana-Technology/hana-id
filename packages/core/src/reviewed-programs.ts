// Journear's reviewed program calls (simpler approvals piece 6, piece C; D1078; the procedure in
// docs/program-review.md). A reviewed call is one function of a program on Journear's verified list
// (verified-contracts.ts), on one network, with the exact reading Journear does of it. It is the only kind of entry
// that takes the red "Journear can't check what this does" box off a program's own function (D1007): a program entry
// never does.
//
// The entries are Sodax's deposit into its spoke asset manager, one per source network and reading (Base, 8453,
// Stellar's public network, Arbitrum 42161, Optimism 10, Polygon 137, BNB Chain 56 (a swap only), Avalanche 43114,
// Ethereum 1, Sui mainnet and Solana mainnet today; sodax-networks.ts), each read as a swap or as the USDC bridge by the shared reader
// (sodax-deposit.ts readSodaxDeposit). An entry covers what its network sends to any other network whose own entry of
// the same reading is live too (destinationCovered), so both ends of a route are reviewed. Pinned data built into the
// popup's bundle: a code release changes it, never D1, the API or a chain (no remote list, D44).
//
// SECURITY: an entry counts only once its review is recorded and signed (`review`: signed by PROGRAM_SIGNER, the Tech
// Lead, the only signer; the date, the note and its sha256; docs/program-review.md step 3) and nothing it waits on is
// open (`waitsOn`: the swap entries wait on Sodax's written answer S1). Until then the entry is treated as absent, by
// every caller, here: `liveReviewedCall` is the only way to an entry, and an unsigned or waiting one matches nothing,
// so the request reads exactly as it does today (red). At merge every entry is unsigned. A note can't change without
// test/reviewed-programs.test.ts failing (its sha256), and the window never reads the note itself.
//
// What a match gives is decided in sodaxReviewedReading below: a card only when the shared reader reads the deposit
// completely with the user's own wallets as the only receivers (ownAddresses, piece B: the vault's, with the signing
// chain's equal to the request's address), the amounts add up exactly, and the destination network's entry for that
// reading is live too; a red line (W7, W8) when the reading finds the money going to someone else; otherwise nothing.
//
// A swap with a partner fee (piece D, D1089) gets the card, with its "Fee" row, only when the entry's own review also
// covers the fee: its `fees` names exactly the intents implementation and code hash Journear read the fee lines from
// (SODAX_FEE_READING), which test/reviewed-programs.test.ts holds equal to the upgrade watch's record. Without that, or
// for any fee the reader doesn't read whole, the swap reads as today (red).
import { base58 } from '@scure/base';
import type { OwnAddresses } from './protocol.ts';
import type { DecodedApproval } from './decode/request.ts';
import { SODAX_USDT_VAULT_MEMBERS } from './sodax-networks.ts';
import { SODAX_SOLANA, SODAX_SUI, SODAX_NETWORKS, SODAX_USDC_VAULT_MEMBERS, type SodaxBridge, type SodaxDepositFacts, type SodaxNetwork, type SodaxNetworkId, type SodaxSwap, paysOutOnSonic, readSodaxDeposit, sodaxNetworkById, sodaxNetworkNamed } from './sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING, REVIEWED_SODAX_SOLANA_PAYOUTS, type ReviewedSodaxAsset, SODAX_HUB_ASSETS, type SodaxHubAsset } from './sodax-hub-assets.ts';
import type { ContractChain } from './verified-contracts.ts';

// The one person who signs a program review (the review procedure's "Who"): the Tech Lead. No one else signs, and an
// agent never does.
/**
 * The name a signed program review carries.
 */
export const PROGRAM_SIGNER = 'Ting Tze Chuen' as const;
export type ProgramSigner = typeof PROGRAM_SIGNER;

// The review procedure's step 3.
/** The signed record of one reviewed call. */
export interface ProgramReview {
  // Gathered or checked the evidence, read every source from its link, wrote or approved the note, and signs.
  /** Who signed the review: PROGRAM_SIGNER. */
  readonly signer: ProgramSigner;
  // An independent agent's re-read of the sources, in a few words (what it re-read and where its report is): an extra
  // check, never a signature. A record never names a second person.
  /** A note on a second reading of the sources, never a signature. Optional; when present, a non-empty string. */
  readonly agentRecheck?: string;
  /** ISO date of the reads. */
  readonly date: string;
  /** The review note's path in Journear's repository (under its program-reviews folder, per partner and date). */
  readonly note: string;
  /** sha256 of the note's bytes, lowercase hex (test/reviewed-programs.test.ts checks it against the file). */
  readonly noteSha256: string;
  /** The decision file naming the entry and its signer (a "D" and its number). */
  readonly decision: string;
  /** What was reviewed, which must be the entry itself: its id, its program and its upgrade-watch records. */
  readonly entry: string;
  readonly program: string;
  readonly code: readonly string[];
  // Plan piece D.
  /**
   * A swap entry's review of the partner fee: the intents implementation and its runtime code hash the signer
   * read the fee lines from. The "Fee" row shows only when this is exactly SODAX_FEE_READING's; absent, or
   * different (Journear re-read another implementation since), and a swap with a fee stays red.
   */
  readonly fees?: { readonly implementation: string; readonly implementationCodeHash: string };
}

// The new code is read by the Tech Lead.
/**
 * The code Journear read the partner fee from: Sodax's intents contract on
 * Sonic, the implementation behind its proxy, read from its source as verified on Sonicscan (exact match). What the
 * reading found, by line of that source (Intents.sol, IntentDataLib.sol):
 * - `createIntent` pulls `inputAmount + fee` of the input token from the caller, the user's hub wallet (Intents.sol 145);
 * - `fillIntent` pays the solver `inputAmount` and, only on the fill that completes the intent, exactly `fee` to the
 *   fee entry's `receiver`, in the input token (242 to 251); all of the output goes to `dstAddress` (229); no cap, no
 *   fee of Sodax's or the solver's own, and nothing compares the fee with anything;
 * - `cancelIntent` pays the receiver its share for a part already filled and refunds the rest, fee included, to the
 *   intent's source address (184 to 196): with partial fills refused (the reader), nothing is filled before a cancel;
 * - in an array envelope (type 0) a fee entry is taken while the fee taken so far is fee 0 to the zero address
 *   (IntentDataLib.sol 93): the first entry that isn't all zero counts, so `[fee(0, 0), fee(x, r)]` pays `x` to `r`,
 *   and any later entry is ignored. The reader refuses every array;
 *   an unknown type byte is ignored by the contract (getData returns no fee, 84): the reader refuses it.
 * Any change of the implementation or its code (the upgrade watch, scripts/check-reviewed-programs.ts) means this no
 * longer describes what runs: the record and this pin must change together, and a review's `fees` must name the new
 * pin, so the row stays off until the new code has been read.
 */
export const SODAX_FEE_READING = Object.freeze({
  /** The upgrade watch's record of the program (scripts/lib/reviewed-programs-record.ts). */
  code: 'sodax-intents',
  proxy: '0x6382d6ccd780758c5e8a6123c33ee8f4472f96ef',
  implementation: '0x6695855f185e917b593d29b49fffeca02df6b512',
  /** keccak256 of the implementation's runtime code, as read from two public Sonic providers on 2026-12-16. */
  implementationCodeHash: '0xf5b99b66c28ab974ffb041f3ae09cac9e3b422b04c78bbd7e36c14d60cdce4dd',
  /** The verified source (solc v0.8.33+commit.64118f21, optimizer 200 runs, EVM prague, no via-IR). */
  source: 'https://sonicscan.org/address/0x6695855f185e917b593d29b49fffeca02df6b512#code',
  /** sha256 of the two source files read, as Sonicscan serves them (contracts/intents/). */
  sourceSha256: Object.freeze({
    'Intents.sol': '438bed5e4060c5ccab6f10adf66e3181eed83de4e323474a4609254b26d21539',
    'IntentDataLib.sol': 'cb90a33a4a4c8ba67ca344a98f8a60678baeb3dfdb5d5013812635ee9dfc2fb3',
  }),
  /** The day of the reads. */
  date: '2026-12-16',
});

/**
 * The code a swap that starts on Sonic is read against (sodax-sonic-intent.ts readSodaxSonicIntent): the same intents
 * implementation and source as SODAX_FEE_READING (Intents.sol, IntentDataLib.sol), with AddressLib.sol added (the
 * sha256 of each as Sonicscan served them), re-read on 2026-12-21 for a direct call from the user's own address. What
 * the reader rests on, by line:
 * - `getData` gives no fee, no hook and no delivery data for an empty `data` (IntentDataLib.sol 58 to 61), so with the
 *   reader's empty `data`, `createIntent` takes exactly `inputAmount` of the input token from the sender
 *   (Intents.sol 135 to 156, the pull at 145): `transferFrom` requires `msg.value` to equal it for S, and pulls a token
 *   from `msg.sender` without looking at `msg.value`, which then stays in the contract (271 to 278);
 * - `createIntent` compares `creator` with the sender only for a hook (141), and checks no deadline, ratio or
 *   destination;
 * - `cancelIntent`: the creator at any time, anyone after a deadline that isn't 0 (170 to 201, the rule at 177 to
 *   181); the refund goes to `srcAddress` on `srcChain` (196). The deadline does nothing else: `fillIntent` never
 *   reads it (209 to 252), so a fill stays possible after it until someone cancels, and the intent's minimum output
 *   is the only price protection;
 * - `sendToken`: to the hub's own id (HUB_CHAIN_ID, 146, set only when the contract was initialized, 103) it pays the
 *   address straight on Sonic (297 to 298), the bytes read by `AddressLib.toAddress`, which requires exactly 20 bytes
 *   and takes them as the address (AddressLib.sol 5 to 16, the length check at 6); to any other id through the hub asset manager, which reverts for a token that isn't a
 *   hub asset of that id (288 to 304). So a refund to source chain 146 comes straight back, and a Sonic payout (a
 *   destination of 146) is a plain transfer;
 * - `fillIntent`: all of the output to `dstAddress` on `dstChain` (229), no partial fill unless allowed (220), only a
 *   named solver if one is set (221), only allowlisted solvers while the allowlist is on (222). For an intent with a
 *   hook it pulls the input from the hook's address (234), and anyone may create an intent naming any address as its
 *   hook (140 to 143, the creator being the sender): a leftover allowance to the contract from an address whose code
 *   accepts the hook calls is spendable by such an intent, filled by an honest solver;
 * - `ownerCancelIntent`: Sodax's owner can end an intent and send what is left of its input to any address (310 to
 *   325), as for every Sodax swap.
 * Any change of the implementation or its code (the upgrade watch) means this no longer describes what runs: the
 * record and this pin must change together, after the new code has been read again.
 */
export const SODAX_SONIC_INTENT_READING = Object.freeze({
  /** The upgrade watch's record of the program (scripts/lib/reviewed-programs-record.ts). */
  code: 'sodax-intents',
  proxy: '0x6382d6ccd780758c5e8a6123c33ee8f4472f96ef',
  implementation: '0x6695855f185e917b593d29b49fffeca02df6b512',
  /** keccak256 of the implementation's runtime code (read 2026-12-16; unchanged on 2026-12-21). */
  implementationCodeHash: '0xf5b99b66c28ab974ffb041f3ae09cac9e3b422b04c78bbd7e36c14d60cdce4dd',
  source: 'https://sonicscan.org/address/0x6695855f185e917b593d29b49fffeca02df6b512#code',
  /**
   * sha256 of the source files read: contracts/intents/ (the copies saved on 2026-12-16) and contracts/utils/
   * AddressLib.sol (saved on 2026-12-21 from the same verified source, whose Intents.sol has the same hash).
   */
  sourceSha256: Object.freeze({
    'Intents.sol': '438bed5e4060c5ccab6f10adf66e3181eed83de4e323474a4609254b26d21539',
    'IntentDataLib.sol': 'cb90a33a4a4c8ba67ca344a98f8a60678baeb3dfdb5d5013812635ee9dfc2fb3',
    'AddressLib.sol': '13a9064c046d3f3ada662a17cdae341b36078470e1af5190146b446815eddc7c',
  }),
  /** The source lines the reading rests on, by file, as `first-last` (one line: `n-n`). */
  lines: Object.freeze({
    'AddressLib.sol': Object.freeze({ toAddress: '5-16', exactlyTwentyBytes: '6-6' }),
    'IntentDataLib.sol': Object.freeze({ getDataOfEmptyData: '58-61' }),
    'Intents.sol': Object.freeze({
      hubChainIdSet: '103-103',
      createIntent: '135-156',
      hookBranch: '140-143',
      creatorOnlyForHook: '141-141',
      pullFromSender: '145-145',
      cancelIntent: '170-201',
      whoMayCancel: '177-181',
      refundToSource: '196-196',
      fillIntent: '209-252',
      partialFill: '220-220',
      namedSolver: '221-221',
      solverAllowlist: '222-222',
      outputToDestination: '229-229',
      hookPullsFromHook: '234-234',
      transferFrom: '271-278',
      sendToken: '288-304',
      payToAddressOnHub: '297-298',
      ownerCancelIntent: '310-325',
    }),
  }),
  /** The day of the re-read. */
  date: '2026-12-21',
});

/**
 * The checked-in review notes: each note's path in Journear's repository and the sha256 of its bytes. A review counts
 * only when its note is here with the same hash. The core tests check that this table is exactly the files under the
 * repository's program-reviews folder, read from disk. Empty: no note yet, so no review counts.
 */
export const PROGRAM_REVIEW_NOTES: Readonly<Record<string, string>> = Object.freeze({});

// S5 is docs/security.md open issue (u). Every route to a network needs that network's own entry live too
// (`destinationCovered`), so S5 on Ethereum's entries holds every route to Ethereum as well.
// M5f is the plan piece of that name.
/**
 * An open question an entry waits on: S1, what happens to a swap that expires unfilled; S5, Ethereum's own asset
 * manager build, whose delivery calls a receiving contract's `hook(token, amount, data)` when the delivery carries data;
 * 'M5f', the vault and window part of a Sui deposit (the opt-in setting, the user's Sui address in the
 * window): until it exists neither Sui entry can go live, whatever its review. Solana's entries wait on nothing
 * besides S1 for the swap: a deposit signed on Solana is read as a Sodax deposit with both live checks around it (the
 * vault's upgrade check before the popup and before the key, and the window's held test run).
 */
export type ReviewedCallWait = 'S1' | 'S5' | 'M5f';
/** The questions a network's entries wait on, besides S1 for every swap. */
const NETWORK_WAITS: Readonly<Partial<Record<SodaxNetworkId, readonly ReviewedCallWait[]>>> = Object.freeze({
  ethereum: Object.freeze(['S5'] as const),
  sui: Object.freeze(['M5f'] as const),
});

export interface ReviewedProgramCall {
  /** `sodax-{network}-{reading}`: one entry per source network and reading. */
  readonly id: `sodax-${SodaxNetworkId}-${'swap' | 'bridge'}`;
  readonly partner: 'Sodax';
  /** The Sodax network the deposit is made on (sodax-networks.ts): `chain` is that network's. */
  readonly network: SodaxNetworkId;
  /** The one network the entry holds on: the same address elsewhere is not this entry. */
  readonly chain: ContractChain;
  /** The program, as verified-contracts.ts lists it on `chain` (test). */
  readonly program: string;
  /** The function, as its ABI or contract spec names it at the pinned SDK version. */
  readonly function: string;
  /**
   * How the shared reader must read the call for this entry to apply. What comes out may arrive on another network
   * only when that network's own entry of the same reading is live too (destinationCovered).
   */
  readonly reading: 'swap' | 'bridge';
  /** Where the address, role and call shape come from (https; packages at an exact version). */
  readonly sources: readonly string[];
  /**
   * The upgrade watch's records (scripts/lib/reviewed-programs-record.ts ids) of every contract the entry relies on: the
   * programs the reading names, the hub wallet's code, the hub assets and the vault it runs through, the asset manager
   * that delivers on the other chain, and the owner Safes.
   */
  readonly code: readonly string[];
  /** Questions still open: while any is, the entry is absent. */
  readonly waitsOn: readonly ReviewedCallWait[];
  /** The signed review, or null: unsigned, so absent. */
  readonly review: ProgramReview | null;
}

const networkOf = (id: SodaxNetworkId): SodaxNetwork => sodaxNetworkById(id) as SodaxNetwork;

/** A network's chain as the verified list keys it. */
const chainOfNetwork = (id: SodaxNetworkId): ContractChain => {
  const n = networkOf(id);
  switch (n.kind) {
    case 'evm':
      return Object.freeze({ kind: 'evm', chainId: n.chainId });
    case 'stellar':
      return Object.freeze({ kind: 'stellar', networkPassphrase: n.networkPassphrase });
    case 'sui':
      return Object.freeze({ kind: 'sui', chainIdentifier: n.chainIdentifier });
    case 'solana':
      return Object.freeze({ kind: 'solana', genesisHash: n.genesisHash });
  }
};
/** The program a deposit on the network goes to: its asset manager (on Sui, the one reviewed package; on Solana, its program id). */
const programOf = (id: SodaxNetworkId): string => {
  const n = networkOf(id);
  return n.kind === 'sui' ? n.assetManager.package : n.kind === 'solana' ? n.assetManager.program : n.assetManager;
};
const SODAX_TYPES = 'https://unpkg.com/@sodax/types@2.2.0/dist';
const SODAX_SDK = 'https://unpkg.com/@sodax/sdk@2.2.0/dist';
const SODAX_DEPLOYMENTS = 'https://docs.sodax.com/developers/deployments/mainnet';
const SODAX_INTENTS_DOC = 'https://docs.sodax.com/developers/technical-overview/intents';
/**
 * A Sui entry's own sources, beside the shared ones: the SDK version whose Sui deposit (SuiSpokeService) the reader
 * follows, the config naming the `Config` and connection `State`, and the chain reads of the package and the `Config`.
 */
const SUI_SOURCES = [
  'https://unpkg.com/@sodax/sdk@2.4.0/dist',
  'https://unpkg.com/@sodax/types@2.4.0/dist',
  'https://suivision.xyz/package/0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72',
  'https://suivision.xyz/object/0xcb7346339340b7f8dea40fcafb70721dc2fcfa7e8626a89fd954d46c1f928b61',
] as const;
/**
 * A Solana entry's own sources, beside the shared ones: the SDK version whose Solana deposit (SolanaSpokeService) the
 * reader follows, the config naming the asset manager and connection programs, and the chain's pages of the asset
 * manager and its config account (no source code is published: what stands in for it is the live upgrade check and
 * the test run).
 */
const SOLANA_SOURCES = [
  'https://unpkg.com/@sodax/sdk@2.4.0/dist',
  'https://unpkg.com/@sodax/types@2.4.0/dist',
  'https://solscan.io/account/AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH',
  'https://solscan.io/account/5FnNTHFrcZGmbNtzVCBexxY5LEFYJY93C2xrLRsRyBkL',
] as const;
// Every upgrade-watch record a reading relies on (scripts/lib/reviewed-programs-record.ts), so a change in any of them
// names the entry as affected: the asset manager the user's transaction goes to, the hub programs and the hub wallet's
// own code (which the factory names; added 2026-12-16 after a draft review), the hub asset tokens it may
// spend or pay out, the vault a bridge runs on, the asset manager that delivers on each other network, the message
// layer and its validators on each EVM network, the hub asset manager's settings (relay modes, token map), the hub
// manager (where the Solana and Sui rate limits take their admin messages from; every entry delivers on Sui) and its
// slot 0 (the message layer it sends through), the plain keys the rate limits name (no code at each), and who
// can change each (the owner Safe on each EVM network; the Stellar asset manager's record holds its own admin). The lists
// are built per destination from the network table, the hub-asset table and the vault's members, never by hand: a
// network added to them is in every entry that can deliver to it.
const HUB = [
  'sodax-hub-asset-manager',
  'sodax-hub-asset-manager-settings',
  'sodax-hub-wallet-factory',
  'sodax-hub-wallet',
  'sodax-message-layer-sonic',
  'sodax-message-validators-sonic',
  'sodax-owner-safe-sonic',
  'sodax-hub-manager',
  'sodax-hub-manager-settings',
  'sodax-hub-admin-key',
  'sodax-hub-signers-key',
] as const;
const EVM_DEPOSIT = 'transfer(address,bytes,uint256,bytes)';
const STELLAR_DEPOSIT = 'transfer(from: address, token: address, amount: u128, to: bytes, data: bytes)';
/** As the package's own bytecode declares it (Sodax hasn't published the Move source). */
const SUI_DEPOSIT = 'asset_manager::transfer<T>(&mut Config, &mut connectionv3::State, Coin<T>, vector<u8>, vector<u8>)';
/**
 * As the deployed program's `transfer` takes it (its data: the amount, `to` the user's hub wallet, and the 32-byte hash
 * of the hub calls), with its eleven accounts in seat order as the shared reader pins each one (sodax-deposit.ts
 * readSodaxSolanaDeposit).
 */
const SOLANA_DEPOSIT =
  'transfer(amount: u64, to: bytes, data: bytes) [signer, system_program, config, native_vault, token_vault, signer_token_account, authority, mint, connection, token_program, connection_config]';
const depositFunction = (id: SodaxNetworkId): string => {
  switch (networkOf(id).kind) {
    case 'evm':
      return EVM_DEPOSIT;
    case 'stellar':
      return STELLAR_DEPOSIT;
    case 'sui':
      return SUI_DEPOSIT;
    case 'solana':
      return SOLANA_DEPOSIT;
  }
};
/**
 * Sui's own records (scripts/lib/reviewed-programs-record.ts, piece M5c): the multisig that holds every cap, the
 * package, its UpgradeCap and AdminCap, the `Config` (the package the SDK calls, the hub it sends to, the version gate)
 * and its one executor, the connection's `State` (who signs deliveries) and its AdminCap, the rate limits' state, every
 * token's limit (SUI and USDC first) and its AdminCap, and the UpgradeCaps of the packages the reviewed package links to. The core
 * test holds this list equal to the record's Sui records.
 */
const SUI_SPOKE_CODE = [
  'sodax-sui-asset-manager-package',
  'sodax-sui-asset-manager-upgrade-cap',
  'sodax-sui-asset-manager-admin-cap',
  'sodax-sui-asset-manager-config',
  'sodax-sui-asset-manager-executor',
  'sodax-sui-connection-state',
  'sodax-sui-connection-admin-cap',
  'sodax-sui-connection-upgrade-cap',
  'sodax-sui-rate-limits-state',
  'sodax-sui-rate-limit-sui',
  'sodax-sui-rate-limit-usdc',
  'sodax-sui-rate-limit-balanced-dollar-0391',
  'sodax-sui-rate-limit-wal-356a',
  'sodax-sui-rate-limit-wbtc-0041',
  'sodax-sui-rate-limit-soda-0a03',
  'sodax-sui-rate-limit-soda-1713',
  'sodax-sui-rate-limit-usdt-375f',
  'sodax-sui-rate-limit-cert-549e',
  'sodax-sui-rate-limit-msui-922d',
  'sodax-sui-rate-limit-usdy-960b',
  'sodax-sui-rate-limit-navx-a99b',
  'sodax-sui-rate-limit-deep-deeb',
  'sodax-sui-rate-limit-hasui-bde4',
  'sodax-sui-rate-limit-afsui-f325',
  'sodax-sui-rate-limit-bnusd-ff4d',
  'sodax-sui-rate-limit-usdsui-44f8',
  'sodax-sui-rate-limit-yap-sui-83f1',
  'sodax-sui-rate-limit-trevin-sui-5028',
  'sodax-sui-rate-limits-admin-cap',
  'sodax-sui-rate-limits-upgrade-cap',
  'sodax-sui-dependency-upgrade-cap',
  'sodax-sui-admin',
] as const;
/**
 * Solana's own records (scripts/lib/reviewed-programs-record.ts, piece M6c): the asset manager, the connection and the
 * rate-limit programs (each with its code and upgrade authority), the asset manager's config (where deposits go on the
 * hub: gate 1's pin), the connection's config (who signs deliveries), the rate-limit state and each listed token's
 * limit, the SOL and USDC vaults, the USDC account-creation fee, the Squads multisig that holds every authority, the
 * Squads v4 program whose code runs that multisig, and the three published interfaces. The core test holds this list equal to the record's Solana records.
 */
const SOLANA_SPOKE_CODE = [
  'sodax-solana-asset-manager',
  'sodax-solana-connection',
  'sodax-solana-rate-limit',
  'sodax-solana-asset-manager-config',
  'sodax-solana-connection-config',
  'sodax-solana-rate-limit-state',
  'sodax-solana-rate-limit-sol',
  'sodax-solana-rate-limit-usdc',
  'sodax-solana-vault-sol',
  'sodax-solana-vault-usdc',
  'sodax-solana-usdc-account-fee',
  'sodax-solana-multisig',
  'squads-v4-program',
  'sodax-solana-asset-manager-interface',
  'sodax-solana-connection-interface',
  'sodax-solana-rate-limit-interface',
] as const;

/**
 * A network's own records: its asset manager, and on an EVM network the asset manager's own settings (its message
 * layer and rate limit, which the Safe re-points with no upgrade; PR 509's review), its rate-limit contract, its message
 * layer, its validators and its owner Safe; on Sui, SUI_SPOKE_CODE; on Solana, SOLANA_SPOKE_CODE.
 */
const spokeCode = (id: SodaxNetworkId): readonly string[] => {
  switch (networkOf(id).kind) {
    case 'evm':
      return [`sodax-asset-manager-${id}`, `sodax-asset-manager-settings-${id}`, `sodax-rate-limit-${id}`, `sodax-message-layer-${id}`, `sodax-message-validators-${id}`, `sodax-owner-safe-${id}`];
    case 'stellar':
      return [`sodax-asset-manager-${id}`];
    case 'sui':
      return SUI_SPOKE_CODE;
    case 'solana':
      return SOLANA_SPOKE_CODE;
  }
};
/** A hub asset token's record: `sodax-hub-asset-{network}-{symbol}`. */
const hubAssetCode = (h: SodaxHubAsset): string => `sodax-hub-asset-${h.network}-${h.symbol.toLowerCase()}`;
const hubAssetsOn = (id: SodaxNetworkId): readonly string[] => SODAX_HUB_ASSETS.filter((h) => h.network === id).map(hubAssetCode);
/** What builds the entries: whether Solana takes payouts (REVIEWED_SODAX_SOLANA_PAYOUTS; only tests pass the other). */
export interface SodaxEntryOptions {
  readonly solanaPayouts: boolean;
}
/** Whether a reading may deliver on `to` at all: every network but Solana, and Solana only while it takes payouts. */
const takesPayouts = (to: SodaxNetwork, options: SodaxEntryOptions): boolean => to.kind !== 'solana' || options.solanaPayouts;
/**
 * The networks a reading from `from` may deliver to, in the table's order: for a swap every other network the
 * hub-asset table has a token on (the reviewed listing's), for the bridge every other network with a vault member.
 * Solana only while it takes payouts (REVIEWED_SODAX_SOLANA_PAYOUTS).
 */
const destinationsOf = (from: SodaxNetworkId, reading: 'swap' | 'bridge', options: SodaxEntryOptions): readonly SodaxNetworkId[] =>
  SODAX_NETWORKS.filter((n) => n.id !== from && takesPayouts(n, options) && (reading === 'swap' ? SODAX_HUB_ASSETS.some((h) => h.network === n.id) : SODAX_USDC_VAULT_MEMBERS.some((m) => m.network === n.id)))
    .map((n) => n.id);
/** An entry's upgrade-watch records: its own network's, the hub's, what it may spend or pay out, and each destination's. */
function codeOf(from: SodaxNetworkId, reading: 'swap' | 'bridge', options: SodaxEntryOptions): readonly string[] {
  const to = destinationsOf(from, reading, options);
  if (reading === 'swap') return [...spokeCode(from), 'sodax-intents', ...HUB, ...hubAssetsOn(from), ...to.flatMap(hubAssetsOn), ...to.flatMap(spokeCode)];
  // Every member's USDC hub asset, Solana's too whether or not it takes payouts: the vault holds them all.
  const members = SODAX_USDC_VAULT_MEMBERS.map((m) => SODAX_HUB_ASSETS.find((h) => h.network === m.network && h.hubAsset.toLowerCase() === m.hubAsset.toLowerCase()) as SodaxHubAsset);
  // The rate-limit contract the vault calls on every deposit and withdrawal (its `rateLimits()`), and the vault's word
  // that names it.
  return [...spokeCode(from), ...HUB, 'sodax-usdc-vault', 'sodax-usdc-vault-settings', 'sodax-vault-rate-limits', ...members.map(hubAssetCode), ...to.flatMap(spokeCode)];
}
/** The sources of one network's entry: the shared ones, then Sui's or Solana's own. */
const sourcesOf = (network: SodaxNetworkId, reading: 'swap' | 'bridge'): readonly string[] => {
  const shared = reading === 'swap' ? [SODAX_TYPES, SODAX_DEPLOYMENTS, SODAX_SDK, SODAX_INTENTS_DOC] : [SODAX_TYPES, SODAX_DEPLOYMENTS, SODAX_SDK];
  const kind = networkOf(network).kind;
  return [...shared, ...(kind === 'sui' ? SUI_SOURCES : kind === 'solana' ? SOLANA_SOURCES : [])];
};
/**
 * One network's entry for one reading, unsigned (`review: null`); a swap waits on S1, Ethereum's entries on S5 and
 * Sui's on M5f too.
 */
function entryOf(network: SodaxNetworkId, reading: 'swap' | 'bridge', options: SodaxEntryOptions): ReviewedProgramCall {
  return Object.freeze({
    id: `sodax-${network}-${reading}` as const,
    partner: 'Sodax' as const,
    network,
    chain: chainOfNetwork(network),
    program: programOf(network),
    function: depositFunction(network),
    reading,
    sources: Object.freeze([...sourcesOf(network, reading)]),
    code: Object.freeze([...codeOf(network, reading, options)]),
    waitsOn: Object.freeze([...(reading === 'swap' ? (['S1'] as const) : []), ...(NETWORK_WAITS[network] ?? [])]),
    review: null,
  });
}

/**
 * The entries as `options` builds them, one per source network and reading, in the build's order. Only tests pass
 * options other than the build's (REVIEWED_PROGRAMS).
 */
export function sodaxEntries(options: SodaxEntryOptions): readonly ReviewedProgramCall[] {
  const e = (network: SodaxNetworkId, reading: 'swap' | 'bridge') => entryOf(network, reading, options);
  return Object.freeze([
    e('base', 'swap'),
    e('base', 'bridge'),
    e('stellar', 'swap'),
    e('stellar', 'bridge'),
    e('arbitrum', 'swap'),
    e('arbitrum', 'bridge'),
    // Piece F4: BNB Chain has no bridge entry (no USDC among the vault's members).
    e('optimism', 'swap'),
    e('optimism', 'bridge'),
    e('polygon', 'swap'),
    e('polygon', 'bridge'),
    e('bnb', 'swap'),
    e('avalanche', 'swap'),
    e('avalanche', 'bridge'),
    e('ethereum', 'swap'),
    e('ethereum', 'bridge'),
    e('sui', 'swap'),
    e('sui', 'bridge'),
    // Solana's two, unsigned (the swap waiting on S1): as a source, for a deposit signed on Solana that the staff
    // demo's decoder reads whole; as a destination, only while Solana takes payouts.
    e('solana', 'swap'),
    e('solana', 'bridge'),
  ]);
}

// All are unsigned at merge, and the swaps also wait on S1: nothing here takes a red box off until the Tech Lead has
// signed an entry in a later code release.
/**
 * The entries, one per source network and reading. An unsigned one (`review: null`), or one that waits on a question,
 * takes no red box off.
 */
export const REVIEWED_PROGRAMS: readonly ReviewedProgramCall[] = sodaxEntries({ solanaPayouts: REVIEWED_SODAX_SOLANA_PAYOUTS });

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;
const ZERO_SHA256 = '0'.repeat(64);
const DECISION = /^D\d+$/u;
const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
/** Every key a review record may have (ProgramReview's): any other key, a `second` or a `reviewer` included, is no review. */
const REVIEW_KEYS: ReadonlySet<string | symbol> = new Set(['signer', 'agentRecheck', 'date', 'note', 'noteSha256', 'decision', 'entry', 'program', 'code', 'fees'] satisfies (keyof ProgramReview)[]);

/** Where an entry's review note must be: the partner's folder, named by the review's date and the entry's id. */
export const reviewNotePath = (entry: Pick<ReviewedProgramCall, 'id' | 'partner'>, date: string): string => `docs/program-reviews/${entry.partner.toLowerCase()}/${date}-${entry.id}.md`;

// No other key, so a record names no second person: a `second` or `reviewer` field is refused. `agentRecheck` never signs.
/**
 * Whether `review` is a whole signed record of `entry`: signed by PROGRAM_SIGNER, with no key but ProgramReview's, any
 * `agentRecheck` a non-empty string, an ISO date, the entry's own id, program
 * and upgrade-watch records, its note at `reviewNotePath` with a non-zero sha256 that `notes` (the checked-in notes,
 * PROGRAM_REVIEW_NOTES) holds for that path, and a decision. Anything less (null included) is no review.
 */
export function isSignedReview(review: ProgramReview | null | undefined, entry: ReviewedProgramCall, notes: Readonly<Record<string, string>> = PROGRAM_REVIEW_NOTES): review is ProgramReview {
  if (review === null || review === undefined || typeof review !== 'object') return false;
  const recheck: unknown = review.agentRecheck;
  return (
    review.signer === PROGRAM_SIGNER &&
    Reflect.ownKeys(review).every((k) => REVIEW_KEYS.has(k)) &&
    (recheck === undefined || (typeof recheck === 'string' && recheck.trim() !== '')) &&
    typeof review.date === 'string' &&
    ISO_DATE.test(review.date) &&
    review.entry === entry.id &&
    typeof review.program === 'string' &&
    sameProgram(entry.chain, review.program, entry.program) &&
    Array.isArray(review.code) &&
    review.code.length === entry.code.length &&
    review.code.every((c, i) => c === entry.code[i]) &&
    review.note === reviewNotePath(entry, review.date) &&
    typeof review.noteSha256 === 'string' &&
    SHA256_HEX.test(review.noteSha256) &&
    review.noteSha256 !== ZERO_SHA256 &&
    hasOwn(notes, review.note) &&
    notes[review.note] === review.noteSha256 &&
    typeof review.decision === 'string' &&
    DECISION.test(review.decision)
  );
}

// PROGRAM_SIGNER is the Tech Lead; SECURITY above.
/** An entry counts only when signed by PROGRAM_SIGNER and waiting on nothing. */
export const isLiveReviewedCall = (e: ReviewedProgramCall, notes: Readonly<Record<string, string>> = PROGRAM_REVIEW_NOTES): boolean => isSignedReview(e.review, e, notes) && e.waitsOn.length === 0;

const sameChain = (a: ContractChain, b: ContractChain): boolean => {
  switch (a.kind) {
    case 'evm':
      return b.kind === 'evm' && a.chainId === b.chainId;
    case 'stellar':
      return b.kind === 'stellar' && a.networkPassphrase === b.networkPassphrase;
    case 'sui':
      return b.kind === 'sui' && a.chainIdentifier === b.chainIdentifier;
    case 'solana':
      return b.kind === 'solana' && a.genesisHash === b.genesisHash;
  }
};
/** EVM addresses compared lowercase; a Stellar contract, a Sui package id and a Solana program id exactly (each has one spelling). */
const sameProgram = (chain: ContractChain, a: string, b: string): boolean => (chain.kind === 'evm' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The live entries for one network and program (unsigned or waiting ones are absent). */
export function liveReviewedCalls(chain: ContractChain, program: string, list: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS, notes: Readonly<Record<string, string>> = PROGRAM_REVIEW_NOTES): ReviewedProgramCall[] {
  return list.filter((e) => isLiveReviewedCall(e, notes) && sameChain(e.chain, chain) && sameProgram(chain, e.program, program));
}

/** One side of a read Sodax deposit, as the card shows it: the token on its own network, from the hub-asset table. */
export interface SodaxCardSide {
  /** The Sodax network the token is on (sodax-networks.ts). */
  readonly network: SodaxNetworkId;
  /** The table's token: `native` (the chain's coin) or its id there (ERC-20 address, `CODE:ISSUER`). */
  readonly token: SodaxHubAsset['spoke'];
  readonly symbol: string;
  readonly decimals: number;
  /** In the token's smallest unit. */
  readonly amount: bigint;
}

/** A swap's partner fee, as the card's "Fee" row shows it: in the input token, to an account on Sodax's hub. */
export interface SodaxCardFee {
  /** In the input token's smallest unit: part of `send.amount`, never on top of it. */
  readonly amount: bigint;
  /** The fee entry's receiver on Sonic, EIP-55, whole. */
  readonly receiver: string;
  /** Above 1% of the whole deposit (`send.amount`): the amber line W9. */
  readonly high: boolean;
}

/** A Sodax deposit read completely by a live entry, with the user's own wallet as its only receiver. */
export interface SodaxReviewedCard {
  readonly kind: 'card';
  readonly entry: ReviewedProgramCall;
  /** Journear's own words for the window's title (cardTitle). */
  readonly title: string;
  /** The program the user's transaction goes to (the asset manager). */
  readonly program: string;
  /** The whole deposit: what leaves the user's account. */
  readonly send: SodaxCardSide;
  /** What comes out: a swap's minimum (`atLeast`), or a bridge's exact amount. */
  readonly get: SodaxCardSide & { readonly atLeast: boolean };
  /** The user's own address on `get.network`, where it arrives (bound by the reader). */
  readonly receiver: string;
  /** The user's own hub wallet on Sonic, the deposit's first stop. */
  readonly hubWallet: string;
  /** A swap's intent id and deadline (unix seconds), for the details. */
  readonly intentId?: bigint;
  readonly deadline?: bigint;
  /** A swap's partner fee, only when the entry's review covers fees (reviewCoversFees). */
  readonly fee?: SodaxCardFee;
}

/**
 * A Sodax deposit a live entry's network and program cover, whose money goes to someone else. `unchecked_chain`
 * (W7): what it pays out arrives on a chain Journear has no reading for. `someone_else` (W8): the hub wallet, the
 * intent's creator or source, or the receiver isn't the user's; `address` is the receiver, whole, when it decodes
 * canonically and is known.
 */
export interface SodaxReviewedRed {
  readonly kind: 'red';
  readonly entry: ReviewedProgramCall;
  readonly line: 'unchecked_chain' | 'someone_else';
  readonly address?: string;
}

export type SodaxReviewedReading = SodaxReviewedCard | SodaxReviewedRed;

// `ownAddresses`: plan piece B.
/**
 * The user's own addresses as the reviewed reading takes them: `ownAddresses`, and the session's Sui and
 * Solana addresses when the window was given them (absent today: the approve request carries `{evm, stellar}` only).
 * Without a Sui address no card delivers on Sui, and a payout on Sui or Solana reads as today's window.
 */
export type SodaxReviewedOwn = OwnAddresses & { readonly sui?: string; readonly solana?: string };

export interface SodaxReviewedOptions {
  // `ownAddresses`: plan piece B.
  /** The user's own addresses (`ownAddresses`, as the window took them), or null: no card. */
  readonly own: SodaxReviewedOwn | null;
  /**
   * The window's clock (the device's): a swap's deadline is also held to be after it and at most an hour from it. The
   * check that counts is the vault's, on its server-corrected clock: it sends `own` only for a swap whose deadline is
   * after now and at most an hour away (sodax-own-addresses.ts), and without `own` there is no card. A device clock that
   * is off can only take a card away, never give one.
   */
  readonly nowMs: number;
  /** The reviewed list; the default is the build's own. Only tests pass another. */
  readonly list?: readonly ReviewedProgramCall[];
  /** The checked-in review notes; the default is the build's own (PROGRAM_REVIEW_NOTES). Only tests pass another. */
  readonly notes?: Readonly<Record<string, string>>;
  /** Whether Solana takes payouts; the default is the build's own (REVIEWED_SODAX_SOLANA_PAYOUTS). Only tests pass another. */
  readonly solanaPayouts?: boolean;
}

/** The reader's `why` for a swap to a chain it has no reading for (sodax-deposit.ts checkSwapIntent). */
const UNCHECKED_CHAIN_WHY = 'a swap to a chain the demo doesn’t list';
/** The reader's `why` for a receiver that is canonical but not the user's (sodax-deposit.ts ownRecipient). */
const NOT_YOURS_WHY = 'a recipient that isn’t yours';

/**
 * The chain and program a decoded request calls, for the entries' lookup: an EVM transaction's `to`, a Stellar
 * transaction's one contract call, a mainnet Sodax deposit's last Move call on Sui, or a mainnet Sodax deposit's
 * `transfer` program on Solana (the decoder's `sodax` variant only, which the decoder gives only with its explicit
 * Sodax option: a plain or token send on Solana is no call of a reviewed program). Exported for its tests only.
 */
export const reviewedCallChainOf = (decoded: DecodedApproval): { chain: ContractChain; program: string | null } | null => {
  if (decoded.kind === 'solana_tx' && decoded.network === 'mainnet' && decoded.send === 'sodax') {
    // The deposit's own call: its third instruction, the one the reader read as `transfer` (never a pinned constant).
    const ix = decoded.message.instructions[2];
    const program = ix ? decoded.message.accountKeys[ix.programIndex] : undefined;
    return { chain: { kind: 'solana', genesisHash: SODAX_SOLANA.genesisHash }, program: program ? base58.encode(program) : null };
  }
  if (decoded.kind === 'sui_tx' && decoded.network === 'mainnet' && decoded.send === 'sodax') {
    const call = decoded.tx.commands.at(-1);
    return { chain: { kind: 'sui', chainIdentifier: SODAX_SUI.chainIdentifier }, program: call?.kind === 'MoveCall' ? call.package : null };
  }
  if (decoded.kind === 'evm_tx') return { chain: { kind: 'evm', chainId: decoded.chainId }, program: decoded.tx.to };
  if (decoded.kind === 'stellar_tx') {
    const ops = decoded.envelope.tx.operations;
    const op = ops[0];
    const program = ops.length === 1 && op?.type === 'invokeHostFunction' && op.hostFunction.type === 'invokeContract' ? op.hostFunction.contract : null;
    return { chain: { kind: 'stellar', networkPassphrase: decoded.networkPassphrase }, program };
  }
  return null;
};

const sideOf = (a: ReviewedSodaxAsset, amount: bigint): SodaxCardSide => ({ network: a.network, token: a.token, symbol: a.symbol, decimals: a.decimals, amount });
/** The table's row for `hubAsset` on `network`: a token is found by its hub asset, never by its symbol (two may share one). */
const hubAssetOn = (network: SodaxNetworkId, hubAsset: string): SodaxHubAsset | undefined => SODAX_HUB_ASSETS.find((h) => h.network === network && h.hubAsset.toLowerCase() === hubAsset.toLowerCase());

/**
 * Whether a live `entry`'s reading may show as a card when what comes out arrives on `to`: only when `to` is another
 * network that takes payouts (Solana only while REVIEWED_SODAX_SOLANA_PAYOUTS says so) and that network's own entry of
 * the same reading is live too (`live`: every live entry of the list), so both ends of the route have been reviewed. A
 * payout on the entry's own network matches no entry and reads as today. The one place the entry model is decided: a
 * model where each entry lists its destinations replaces this function only.
 */
export function destinationCovered(entry: ReviewedProgramCall, to: SodaxNetwork, live: readonly ReviewedProgramCall[], solanaPayouts: boolean = REVIEWED_SODAX_SOLANA_PAYOUTS): boolean {
  return to.id !== entry.network && takesPayouts(to, { solanaPayouts }) && live.some((e) => e.partner === entry.partner && e.network === to.id && e.reading === entry.reading);
}

// The words are approved by the Tech Lead.
// USDT's as approved for its bridge.
/**
 * The window's title for a card, in Journear's own words: "Swap on Sodax" for a swap, and
 * "Move USDC to {network}" for the bridge, naming the network the USDC arrives on ("Move USDT to {network}", "Move USDT
 * to Sonic" for USDT).
 */
export const cardTitle = (reading: ReviewedProgramCall['reading'], to: { readonly name: string }, symbol: SodaxBridge['symbol'] = 'USDC'): string => (reading === 'swap' ? 'Swap on Sodax' : `Move ${symbol} to ${to.name}`);

/**
 * What a live reviewed call makes of a decoded request (never throws): a card, a red line, or null for "read it as
 * today". Null for anything that isn't an EVM or Stellar transaction to a program a live entry lists on that exact
 * network, for a deposit with no hub calls, for any Sodax call the shared reader doesn't read, and for a complete
 * reading when the window has no `own` addresses (the card needs the window's own proof of the receiver).
 */
export function sodaxReviewedReading(decoded: DecodedApproval, signer: string, options: SodaxReviewedOptions): SodaxReviewedReading | null {
  try {
    return reviewed(decoded, signer, options);
  } catch {
    return null;
  }
}

function reviewed(decoded: DecodedApproval, signer: string, options: SodaxReviewedOptions): SodaxReviewedReading | null {
  const at = reviewedCallChainOf(decoded);
  if (!at || at.program === null) return null;
  const list = options.list ?? REVIEWED_PROGRAMS;
  const notes = options.notes ?? PROGRAM_REVIEW_NOTES;
  const entries = liveReviewedCalls(at.chain, at.program, list, notes);
  if (entries.length === 0) return null;
  const signingFamily = at.chain.kind;
  // Piece B: the signing chain's own address must be the one the request (and its digest) names.
  // Each family's own address only: a Solana deposit is never checked against the Sui address, nor the reverse.
  const ownOnChain = options.own && (signingFamily === 'evm' ? options.own.evm : signingFamily === 'stellar' ? options.own.stellar : signingFamily === 'sui' ? options.own.sui : signingFamily === 'solana' ? options.own.solana : undefined);
  const own = options.own && ownOnChain === signer ? options.own : null;
  // A partner fee is read (one fee entry, whole); whether it may show is the entry's review's (swapCard).
  const reading = readSodaxDeposit(decoded, signer, { listing: REVIEWED_SODAX_LISTING, receivers: own ? { wallets: own } : 'shown', nowMs: options.nowMs, fees: 'read' });
  const anyEntry = entries[0] as ReviewedProgramCall;
  if (reading.kind === 'unread' && reading.reason === 'wrong_destination') {
    // The receiver is canonical (the reader checked its form before its owner). Only a swap reads as "a swap to a chain
    // the demo doesn't list" (a bridge to a network the receivers can't receive on is `unknown_call`, so null below):
    // for a swap to a network the listing has but the user's addresses can't receive on (Sui or Solana, with no
    // address of the user's there), read it again with the receiver only shown, to tell the two apart; and for a
    // receiver that isn't the user's, to show it whole.
    const shown = reading.why === UNCHECKED_CHAIN_WHY || reading.why === NOT_YOURS_WHY ? readSodaxDeposit(decoded, signer, { listing: REVIEWED_SODAX_LISTING, receivers: 'shown', nowMs: options.nowMs, fees: 'read' }) : null;
    if (reading.why === UNCHECKED_CHAIN_WHY) {
      // A swap paying out on a network the reviewed listing has (Sui, Solana) whose receiver can't be bound to the user:
      // no card and no red line from here, today's window (a card needs the destination's entry and the user's own
      // address there). Only a swap gets here: `shown` is never a bridge.
      if (shown && shown.kind === 'swap') return null;
      return { kind: 'red', entry: anyEntry, line: 'unchecked_chain' };
    }
    if (reading.why === NOT_YOURS_WHY) {
      const address = shown?.kind === 'swap' ? shown.swap.recipient : shown?.kind === 'bridge' ? shown.bridge.recipient : undefined;
      return { kind: 'red', entry: anyEntry, line: 'someone_else', ...(address !== undefined ? { address } : {}) };
    }
    return { kind: 'red', entry: anyEntry, line: 'someone_else' };
  }
  if (!own || (reading.kind !== 'swap' && reading.kind !== 'bridge')) return null;
  const entry = entries.find((e) => e.reading === reading.kind);
  if (!entry) return null;
  const live = list.filter((e) => isLiveReviewedCall(e, notes));
  const solanaPayouts = options.solanaPayouts ?? REVIEWED_SODAX_SOLANA_PAYOUTS;
  return reading.kind === 'swap' ? swapCard(entry, at.program, reading, reading.swap, live, solanaPayouts) : bridgeCard(entry, at.program, reading, reading.bridge, live, solanaPayouts);
}

/**
 * Whether `entry`'s review covers a partner fee: its `fees` names exactly the implementation and code hash Journear read
 * the fee from (SODAX_FEE_READING), and the entry's upgrade-watch records include that program's. Only a swap entry's
 * review can; an entry that isn't live never gets this far.
 */
export function reviewCoversFees(entry: ReviewedProgramCall): boolean {
  const f = entry.review?.fees;
  return (
    entry.reading === 'swap' &&
    entry.code.includes(SODAX_FEE_READING.code) &&
    typeof f === 'object' &&
    f !== null &&
    typeof f.implementation === 'string' &&
    typeof f.implementationCodeHash === 'string' &&
    f.implementation.toLowerCase() === SODAX_FEE_READING.implementation &&
    f.implementationCodeHash.toLowerCase() === SODAX_FEE_READING.implementationCodeHash
  );
}

/** W9's threshold: a fee above 1% of the whole deposit (what "You send" shows). */
const isHighFee = (fee: bigint, sent: bigint): boolean => fee * 100n > sent;

/**
 * The network a card's reading delivers on, when the entry covers it (destinationCovered) and the deposit is the
 * entry's own network's; otherwise null (no card).
 */
function coveredDestination(entry: ReviewedProgramCall, d: SodaxDepositFacts<ReviewedSodaxAsset>, toChain: string, live: readonly ReviewedProgramCall[], solanaPayouts: boolean): SodaxNetwork | null {
  const to = sodaxNetworkNamed(toChain);
  if (!to || d.asset.network !== entry.network || !destinationCovered(entry, to, live, solanaPayouts)) return null;
  return to;
}

/**
 * A swap's card, only when its amounts add up exactly: the approval is the whole deposit, and the intent's input and
 * its fee (when the entry's review covers fees) are all of it.
 */
function swapCard(entry: ReviewedProgramCall, program: string, d: SodaxDepositFacts<ReviewedSodaxAsset>, s: SodaxSwap, live: readonly ReviewedProgramCall[], solanaPayouts: boolean): SodaxReviewedCard | null {
  const to = coveredDestination(entry, d, s.toChain, live, solanaPayouts);
  // A payout on Sonic itself is no network an entry covers (the reviewed listing has no `hub` member, so it isn't read
  // at all): no card, today's red.
  if (!to || paysOutOnSonic(s) || d.extraNativeValue !== 0n || d.amount <= 0n) return null;
  // A fee is shown only under a review of the code that pays it; otherwise the swap is today's red.
  if (s.fee && !reviewCoversFees(entry)) return null;
  const fee = s.fee?.amount ?? 0n;
  // "You send" is the whole deposit: nothing of it may stay behind in the hub wallet unsaid. The contract pulls exactly
  // inputAmount + fee, so with a fee the two must add up to it; the input must be something (the contract divides by it).
  if (s.approved !== d.amount || s.inputAmount + fee !== s.approved || s.inputAmount <= 0n) return null;
  // The output by its hub asset, the one the reader read the minimum in: its symbol and decimals are that row's.
  const out = hubAssetOn(to.id, s.outputHubAsset);
  if (!out || out.symbol !== s.outputSymbol) return null;
  return {
    kind: 'card',
    entry,
    title: cardTitle('swap', to),
    program,
    send: sideOf(d.asset, d.amount),
    get: { network: out.network, token: out.spoke, symbol: out.symbol, decimals: out.decimals, amount: s.minOutputAmount, atLeast: true },
    receiver: s.recipient,
    hubWallet: d.hubWallet,
    intentId: s.intentId,
    deadline: s.deadline,
    ...(s.fee ? { fee: { amount: s.fee.amount, receiver: s.fee.receiver, high: isHighFee(s.fee.amount, d.amount) } } : {}),
  };
}

/** The USDC bridge's card: exactly the deposit arrives, on the destination network. */
function bridgeCard(entry: ReviewedProgramCall, program: string, d: SodaxDepositFacts<ReviewedSodaxAsset>, b: SodaxBridge, live: readonly ReviewedProgramCall[], solanaPayouts: boolean): SodaxReviewedCard | null {
  const to = coveredDestination(entry, d, b.toChain, live, solanaPayouts);
  if (!to || d.extraNativeValue !== 0n || d.amount <= 0n) return null;
  // The two vault members by their own network: the deposit's, and the destination's; what arrives is the destination
  // member's own row, found by its hub asset.
  const side = SODAX_USDC_VAULT_MEMBERS.find((u) => u.network === to.id);
  const from = SODAX_USDC_VAULT_MEMBERS.find((u) => u.network === d.asset.network);
  const out = side && hubAssetOn(to.id, side.hubAsset);
  if (!out || !side || !from || out.decimals !== side.decimals || out.symbol !== b.symbol || from.hubAsset.toLowerCase() !== d.asset.sodaxHubAsset.toLowerCase()) return null;
  // Exact: the reader already refused any amount that doesn't convert to whole units of the destination.
  const delivered = (d.amount * 10n ** BigInt(18 - from.decimals)) / 10n ** BigInt(18 - side.decimals);
  return {
    kind: 'card',
    entry,
    title: cardTitle('bridge', to, b.symbol),
    program,
    send: sideOf(d.asset, d.amount),
    get: { network: out.network, token: out.spoke, symbol: out.symbol, decimals: out.decimals, amount: delivered, atLeast: false },
    receiver: b.recipient,
    hubWallet: d.hubWallet,
  };
}

/** The upgrade watch's record of each sodaUSDT vault member's hub asset: `sodax-hub-asset-{network}-usdt`. */
const USDT_MEMBER_RECORDS: readonly string[] = SODAX_USDT_VAULT_MEMBERS.map((m) => `sodax-hub-asset-${m.network}-usdt`);

// The reading: the Sodax integration doc, section 13.
/**
 * What a bridge that starts on Sonic is read against (sodax-sonic-bridge.ts readSodaxSonicBridge): Sodax's wallet
 * router and the code its wallets run, read from their source on 2026-12-21,
 * and the sodaUSDC vault and hub asset manager its last four calls go through, as every bridge's do. What the reader
 * rests on: `route` takes the wallet from the sender alone (salt = keccak256(router ‖ sender)) and nothing in the calls
 * can name another; only the router may make a wallet run calls, and the router's owner (Sodax's Safe on Sonic); a
 * call that reverts reverts the whole `route`, while one that returns `false`, or a call to an address with no code,
 * is not caught, so each call's target is pinned to a contract that reverts on failure. `records` are the upgrade
 * watch's records of all of it: the router, the wallet code and the router's pending owner; the hub asset manager, its
 * settings, its message layer and validators and the owner Safe on Sonic; the hub manager, its slot 0 and the plain keys
 * hubAdmin and hubSigners (Sui, a member, takes its payout limits from it); the vault and every member's USDC hub asset;
 * and every member network's own records (where the bridge may deliver). A change in any of them names this reading;
 * the record and this pin change together, after the new code has been read again.
 */
export const SODAX_SONIC_BRIDGE_READING = Object.freeze({
  router: Object.freeze({ code: 'sodax-sonic-wallet-router', proxy: '0xc67c3e55c665e78b25dc9829b3aa5af47d914733', implementation: '0x6325cdcbfa700ce5bf662e273a65a54ad1d435fa', implementationCodeHash: '0x6f46bfb818e45977e78368d44c3226b475fe66d97a1d8b4c8bc70beb7a53f7d2' }),
  /** The code every router wallet runs: the router's slot 0, and the code at that address. */
  routerWallet: Object.freeze({ code: 'sodax-sonic-router-wallet', holder: '0xc67c3e55c665e78b25dc9829b3aa5af47d914733', implementation: '0x213de7fa4f664c3551bb040a8bdafab4513071fa', implementationCodeHash: '0xadefa2f090b587abfc8d4454a2cb35eb2eef3249cf2bc5a943b29a96249e94b2' }),
  vault: Object.freeze({ code: 'sodax-usdc-vault', proxy: '0xabbb91c0617090f0028bdc27597cd0d038f3a833', implementation: '0xba5208c1ee558c8e150bf9a0cf6cc4b43cdbbee8', implementationCodeHash: '0xcffb91133a26bf7c50a64a0dd68838a864fa8d0417ca6e27e22a8bbf744b3d22' }),
  hubAssetManager: Object.freeze({ code: 'sodax-hub-asset-manager', proxy: '0x60c5681bd1db4e50735c4ca3386005a4ba4937c0', implementation: '0xe2cac39dc98b690e96aa0926ed48dbc8933b427b', implementationCodeHash: '0x63232785591059f647154aa606ca0e551a6876c277282ef506d587b992ebd8ca' }),
  records: Object.freeze([
    'sodax-sonic-wallet-router',
    'sodax-sonic-router-wallet',
    'sodax-sonic-wallet-router-settings',
    'sodax-hub-asset-manager',
    'sodax-hub-asset-manager-settings',
    'sodax-message-layer-sonic',
    'sodax-message-validators-sonic',
    'sodax-owner-safe-sonic',
    // The hub manager, its slot 0 and the two plain keys the Solana and Sui rate limits name: a bridge from Sonic may
    // deliver on Sui (a vault member), whose payout limits the hub manager can change.
    'sodax-hub-manager',
    'sodax-hub-manager-settings',
    'sodax-hub-admin-key',
    'sodax-hub-signers-key',
    'sodax-usdc-vault',
    'sodax-usdc-vault-settings',
    ...SODAX_USDC_VAULT_MEMBERS.map((m) => hubAssetCode(SODAX_HUB_ASSETS.find((h) => h.network === m.network && h.hubAsset.toLowerCase() === m.hubAsset.toLowerCase()) as SodaxHubAsset)),
    ...SODAX_USDC_VAULT_MEMBERS.flatMap((m) => spokeCode(m.network)),
    // The USDT bridge piece: a route of Sonic's USDT runs through the sodaUSDT vault and its members (their networks are already
    // above), and both vaults through the one rate-limit contract (SODAX_USDT_BRIDGE_READING).
    'sodax-usdt-vault',
    'sodax-usdt-vault-settings',
    ...USDT_MEMBER_RECORDS,
    'sodax-vault-rate-limits',
  ]) as readonly string[],
  /** The day of the reading. */
  date: '2026-12-21',
});


/**
 * What a USDT bridge is read against (the USDT bridge piece; sodax-deposit.ts checkBridgeVaultCalls with the sodaUSDT vault's row,
 * read only for a listing whose `hub` member lists Sonic's USDT: the staff demo's Sonic config alone): Sodax's sodaUSDT vault
 * on Sonic, read 2026-12-21 at Sonic block 84,405,578 from both Sonic providers (test/fixtures/sodax-usdt-vault-reads.json).
 * It is the sodaUSDC vault's code at another proxy: the same 163-byte proxy build, the same implementation and code
 * hash, the same owner (Sodax's Safe on Sonic, UUPS, no timelock), the same fee recipient and the same rate-limit
 * contract, so the USDC vault's source reading carries over. That rate-limit contract (`rateLimits()` of both vaults)
 * limits share supply and holders' balances, and any of its admins can pause it, which stops every deposit and
 * withdrawal of both vaults; it is watched here for the first time. `records` are the upgrade watch's records of all a
 * USDT bridge goes through: the vault, its members' hub assets, the rate-limit contract, the hub (its wallets, both
 * kinds: the hub wallet a spoke deposit runs from and the router wallet a route from Sonic runs from), and each member
 * network's own records. Sonic's USDT itself is pinned by address only, as Sonic's USDC is (not recorded). A change in
 * any of them names this reading; the record and this pin change together, after the new code has been read again.
 */
export const SODAX_USDT_BRIDGE_READING = Object.freeze({
  vault: Object.freeze({ code: 'sodax-usdt-vault', proxy: '0xbdf1f453fcb61424011bbddcb96cfdb30f3fe876', implementation: '0xba5208c1ee558c8e150bf9a0cf6cc4b43cdbbee8', implementationCodeHash: '0xcffb91133a26bf7c50a64a0dd68838a864fa8d0417ca6e27e22a8bbf744b3d22' }),
  rateLimits: Object.freeze({ code: 'sodax-vault-rate-limits', proxy: '0xa1986e8b7fe5657822e593297cfa1a85354911cc', implementation: '0xda891dcefab4c8faa85be7e66d952e01d9d6e41a', implementationCodeHash: '0xd278361e9db9c7e29eff6bdc1c78a9286298cf4a0dce3d1cab265d1a995e9265' }),
  records: Object.freeze([
    'sodax-usdt-vault',
    'sodax-usdt-vault-settings',
    ...USDT_MEMBER_RECORDS,
    'sodax-vault-rate-limits',
    // The hub's records but the hub manager's (its slot 0 and the two plain keys): it sets only the Solana and Sui
    // payout limits, and no USDT bridge pays out there.
    'sodax-hub-asset-manager',
    'sodax-hub-asset-manager-settings',
    'sodax-hub-wallet-factory',
    'sodax-hub-wallet',
    'sodax-message-layer-sonic',
    'sodax-message-validators-sonic',
    'sodax-owner-safe-sonic',
    'sodax-sonic-wallet-router',
    'sodax-sonic-router-wallet',
    'sodax-sonic-wallet-router-settings',
    ...SODAX_USDT_VAULT_MEMBERS.flatMap((m) => spokeCode(m.network)),
  ]) as readonly string[],
  /** The day of the reading. */
  date: '2026-12-21',
});
