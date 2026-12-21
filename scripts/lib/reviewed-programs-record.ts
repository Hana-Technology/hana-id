// The checked-in record of Sodax's programs (simpler approvals piece 6, piece E: the upgrade watch). For each program
// a reviewed Sodax call will go through, what can change its code and who can change it, as read from the chain, so
// that `check-reviewed-programs <env>` (lib/reviewed-programs-check.ts) can tell when either changed. Mainnet data:
// Sodax runs on mainnet only, so this one record holds for every env. Nothing here is a secret; every value is public
// chain state.
//
// Sodax's EVM programs are upgradeable proxies (UUPS: `upgradeToAndCall` and `proxiableUUID` in the ABIs packaged in
// @sodax/sdk 2.2.0): the code that runs is the implementation named in the proxy's EIP-1967 slot, and the owner (the
// OpenZeppelin v5 Ownable slot) can replace it in one transaction. The owner is a Safe; whoever holds enough of its
// keys can upgrade. The Stellar asset manager is a Soroban contract: its code is the Wasm hash in its instance, and its
// stored `Admin` is a Stellar account whose signers and thresholds decide who acts for it.
//
// One Sonic proxy is not the Safe's: the hub manager, which sends the hub's admin messages to the Solana and Sui rate
// limits, is owned by one plain key (accepted as a known risk on 2026-12-21). Its code, owner and pending owner are
// compared like any proxy's, and the Solana and Sui rate limits' `hubManager` and `hubAdmin` are tied to it.
//
// Sodax's Sui asset manager is an immutable package (piece M5c): an upgrade publishes a new id, which the deposit
// reader refuses, so Sui deposits stop with no one acting (D1169). The record watches what can still change: the
// package's UpgradeCap (a new version), the shared Config (which package the SDK calls, the hub it sends to), the
// connection's State (who signs deliveries), the rate limits' state, and who owns each cap (a 2-of-4 multisig, its
// address recomputed from its keys).
//
// Sodax's Solana programs (piece M6c) are upgradeable by the BPF upgradeable loader: the code is the program-data
// account's bytes after its 45-byte head, which holds the last-deploy slot and the upgrade authority. All three
// programs' authority is vault 0 of a Squads v4 multisig (2 of 3, no time lock), the vault derived again offline from
// the multisig. The record holds each program's head and code hash, the accounts the deposit runs through, decoded, and
// the multisig, and the Squads v4 program the multisig runs on (frozen: its code and its lack of an authority are
// compared); the asset manager's and the connection's heads and the config's hash are gate 1's pins too.
//
// Sodax is a trusted partner (decided 2026-12-21): every Sodax record here carries `trusted: 'sodax'`, so a difference in
// one is a "Note (trusted partner)" for a person to read, never a failure, and Sodax's code gets no security review of
// its own. Bringing a Sodax value up to date is then a plain record edit once a person has seen the note (the value
// it now has, read from the chain). A record of anyone else (the Squads v4 program) is untrusted: changing one of its values is
// a re-review, never a way to make the check pass. docs/operations.md "Sodax upgrade watch" says what to do with a
// note and with a failure.
//
// Besides the programs a user's transaction names, the record holds the code those programs run the deposit through
// on the hub (added 2026-12-16 after a draft review found it unwatched): the hub wallet's code (`WalletFactory`'s
// `implementation()`, a storage slot the owner Safe can change in one transaction, which every user's hub wallet
// delegates to), the sodaUSDC vault the USDC bridge runs on, and the six hub asset tokens (UUPS proxies owned by the
// hub asset manager, which the Safe upgrades through it). After the PR's security review: the hub asset manager's
// settings the Safe changes with no upgrade (the MPC relay switch `relayMode`, the token-to-hub-asset map, the spoke
// asset managers, its message layer and wallet factory) and the message layer itself with its validator sets, on
// Sonic and each EVM spoke; and every value the Stellar asset manager's instance stores besides `Admin` (added
// 2026-12-17). Core's reviewed calls name every record they rely on in their `code`
// (packages/core/src/reviewed-programs.ts), the delivering asset manager on each other network included.
//
// Two values are watched, not compared (D1140): the owner Safe's transaction counter (`nonce`) on each EVM network,
// and the Stellar asset manager instance's last-change ledger (`lastModified`). Each moves when the Safe acts or the
// instance is written, even when what was changed is changed back within one transaction, which a read at one block
// can't see. When one has moved the check prints a NOTICE for a person to read, never a failure; once that person has
// read what the Safe or the contract did, they accept the new value with a one-line edit of that number below
// (docs/operations.md "Sodax upgrade watch", "A notice"). A new EVM network's Safe records its counter with
// `safe('<network>', { nonce: <n> })`.
//
// The partner fee row (piece D, D1089) rests on the `sodax-intents` implementation and code hash below: core's
// SODAX_FEE_READING pins the same two values (packages/core/test/reviewed-programs.test.ts holds them equal), so a new
// value here changes that pin in the same PR, after the Tech Lead has read the new code's fee lines.

import { SQUADS_V4_PROGRAM, type SolanaAccountLayout } from './solana-program-read.ts';
import { suiStringKey } from './sui-program-read.ts';

/**
 * How the record names a network: a key of its own `networks` (Sonic, the hub; each Sodax spoke network by its Sodax
 * network id, as packages/core's sodax-networks.ts names it). A program names the network it is on by that key.
 */
export type ProgramNetwork = string;

export interface ProgramProvider {
  /** A public RPC endpoint with no key in it (https, no path beyond what the provider needs). */
  readonly url: string;
  /** Who runs it: the providers of a network must be different operators. */
  readonly operator: string;
}

export interface EvmNetworkRecord {
  readonly kind: 'evm';
  readonly name: string;
  readonly chainId: number;
  /** The most the two providers' latest blocks may differ by (about two minutes of blocks): more, and one is behind. */
  readonly maxHeightGap: number;
  /**
   * Two providers or three, each run by a different operator. With two, both must answer and agree; with three, at
   * least two must answer, every one that answers must agree, and a provider that doesn't answer is left out.
   */
  readonly providers: readonly [ProgramProvider, ProgramProvider] | readonly [ProgramProvider, ProgramProvider, ProgramProvider];
  /**
   * Sodax's message layer on this network (its asset manager's `connection()`, lowercase) when it is not at the hub's
   * address: BNB Chain's. Absent, the network's message layer is at the address the hub asset manager's `connection`
   * names. packages/sodax's test holds every network's against @sodax/types `addresses.connection`.
   */
  readonly messageLayer?: string;
}

export interface StellarNetworkRecord {
  readonly kind: 'stellar';
  readonly name: string;
  readonly networkPassphrase: string;
  /** The most the two providers' latest ledgers may differ by (about two minutes of ledgers). */
  readonly maxHeightGap: number;
  /** Soroban RPC endpoints: exactly two, different operators. */
  readonly providers: readonly [ProgramProvider, ProgramProvider];
}

/** An upgradeable EVM program: the proxy, the code behind it, and who may change that code. Addresses lowercase. */
export interface EvmProxyRecord {
  readonly kind: 'evm-proxy';
  readonly id: string;
  readonly name: string;
  /** An EVM network of the record (a key of `networks`). */
  readonly network: ProgramNetwork;
  readonly proxy: string;
  /** keccak256 of the proxy's own runtime code. */
  readonly proxyCodeHash: string;
  /** The EIP-1967 implementation slot's address. */
  readonly implementation: string;
  /** keccak256 of the implementation's runtime code. */
  readonly implementationCodeHash: string;
  /** The OpenZeppelin v5 Ownable slot's address: who can call `upgradeToAndCall`. */
  readonly owner: string;
  /**
   * The OpenZeppelin v5 Ownable2Step slot's address, when recorded: who may take ownership with `acceptOwnership`
   * (the zero address: no one). Absent, the slot isn't read.
   */
  readonly pendingOwner?: string;
  /** The EIP-1967 admin and beacon slots: the zero address for a UUPS proxy (a value there is a change). */
  readonly eip1967Admin: string;
  readonly eip1967Beacon: string;
}

/** The Safe that owns the EVM programs, on one chain. Addresses lowercase; `owners` sorted. */
export interface SafeRecord {
  readonly kind: 'evm-safe';
  readonly id: string;
  /** An EVM network of the record (a key of `networks`). */
  readonly network: ProgramNetwork;
  readonly address: string;
  /** keccak256 of the Safe proxy's runtime code. */
  readonly codeHash: string;
  /** Slot 0: the Safe's singleton (its code). */
  readonly singleton: string;
  /** Slot 4: how many signatures it takes. */
  readonly threshold: number;
  /** The owners list (slot 2's linked list from the sentinel), sorted. */
  readonly owners: readonly string[];
  /** The modules list (slot 1's linked list): a module acts for the Safe with no signature. */
  readonly modules: readonly string[];
  /** The transaction guard slot. */
  readonly guard: string;
  /** The fallback handler slot (called by the Safe, never acting as it; watched as one more change). */
  readonly fallbackHandler: string;
  /**
   * Slot 5: the Safe's transaction counter, how many transactions it has executed (D1140). Watched, not compared: when
   * it has moved the check prints a notice naming the Safe's new transactions, never a failure. Accepted with a
   * one-line edit once a person has read them.
   */
  readonly nonce: number;
}

/** A Stellar account's signing rules (a stored `Admin` that is an account). Signers sorted. */
export interface StellarAccountRules {
  readonly masterWeight: number;
  readonly low: number;
  readonly medium: number;
  readonly high: number;
  readonly signers: readonly { readonly signer: string; readonly weight: number }[];
}

/** A Soroban program: its Wasm hash and the `Admin` its instance stores. */
export interface StellarContractRecord {
  readonly kind: 'stellar-contract';
  readonly id: string;
  readonly name: string;
  /** A Stellar network of the record (a key of `networks`). */
  readonly network: ProgramNetwork;
  readonly contract: string;
  /** hex of the instance's Wasm hash. */
  readonly wasmHash: string;
  /** The instance storage's `Admin` (a G… account or a C… contract). */
  readonly admin: string;
  /** When `admin` is an account: its signers and thresholds. */
  readonly adminAccount: StellarAccountRules | null;
  /**
   * Every other value the instance stores, by key (`DataKey::Connection` is `Connection`), with its type first:
   * `address C…`, `bytes 0x…`, `u128 146`, … (lib/reviewed-programs-check.ts `stellarSetting`). Compared: a value
   * changed, a key added or a key gone fails the check. Re-pointing `Connection` or `RateLimit` needs no upgrade.
   */
  readonly settings: Readonly<Record<string, string>>;
  /**
   * The ledger the contract's instance entry was last written in (`lastModifiedLedgerSeq`, D1140): an upgrade, or any
   * change to its instance storage, moves it. Watched, not compared: when it has moved the check prints a notice,
   * never a failure. Accepted with a one-line edit once a person has read what changed it.
   */
  readonly lastModified: number;
}

/**
 * Code with no upgrade path of its own, that a recorded program names in a storage slot: the hub wallet's code, which
 * the wallet factory's slot 0 (`implementation()`) names and every user's hub wallet (a `MinimalWalletProxy`) delegates
 * to on each call. What can change is the slot (the owner Safe's `updateWalletImplementation`, one transaction), and
 * the check reads it. The slot's meaning is the holder's code, which the holder's own record watches. Addresses
 * lowercase.
 */
export interface EvmPointedCodeRecord {
  readonly kind: 'evm-pointed-code';
  readonly id: string;
  readonly name: string;
  readonly network: ProgramNetwork;
  /** The recorded proxy whose storage names the code (its `proxy` address). */
  readonly holder: string;
  /** The holder's storage slot that holds the code's address. */
  readonly slot: string;
  /** The address the slot holds. */
  readonly implementation: string;
  /** keccak256 of its runtime code. */
  readonly implementationCodeHash: string;
  /**
   * The opcodes in its code that would give it an upgrade path (DELEGATECALL, CALLCODE: run other code as itself;
   * SELFDESTRUCT: be replaced): none. The check reads them from the code on every run (a value here is a change).
   */
  readonly upgradeOpcodes: readonly string[];
  /** How "no upgrade path" was proven (for the Tech Lead; not compared). */
  readonly immutable: string;
}

/** One storage word of a recorded program: what it is, its slot, and the 32-byte value read (lowercase hex). */
export interface EvmStorageWord {
  readonly label: string;
  readonly slot: string;
  readonly value: string;
}

/**
 * Settings a recorded program keeps in its storage that change what it does with no upgrade (the owner sets them in
 * one transaction): each word read and compared as it is. The slots come from the program's storage layout (`layout`
 * says how; scripts/test/reviewed-programs-check.test.ts derives each one again), which its own record's code hash
 * pins. A mapping entry or array element is watched only for the keys and indexes recorded: an array's length is
 * recorded with it, so a longer or shorter array is a change.
 */
export interface EvmStorageRecord {
  readonly kind: 'evm-storage';
  readonly id: string;
  readonly name: string;
  readonly network: ProgramNetwork;
  /** The recorded proxy whose storage this is. */
  readonly contract: string;
  /** How the slots were derived (for the Tech Lead; not compared). */
  readonly layout: string;
  readonly words: readonly EvmStorageWord[];
}

/**
 * A plain key the watch can only see from outside: no code at its address (`code`, always `'none'`). Code appearing
 * there (a contract, or an EIP-7702 delegation) fails the record. What the key may sign isn't read.
 */
export interface EvmKeyRecord {
  readonly kind: 'evm-key';
  readonly id: string;
  readonly name: string;
  readonly network: ProgramNetwork;
  readonly address: string;
  readonly code: 'none';
}

export interface SuiNetworkRecord {
  readonly kind: 'sui';
  readonly name: string;
  /** base58 of the genesis checkpoint's digest (GetServiceInfo's `chain_id`). */
  readonly chainIdentifier: string;
  /** The most the two providers' latest checkpoints may differ by (about two minutes of checkpoints). */
  readonly maxHeightGap: number;
  /** gRPC-web origins: exactly two, different operators. */
  readonly providers: readonly [ProgramProvider, ProgramProvider];
}

/** One row of a Sui package's linkage table (fixed when the package is published). Ids canonical. */
export interface SuiLinkageRecord {
  readonly original: string;
  readonly upgraded: string;
  readonly version: string;
}

/**
 * A Sui package: immutable, so its code can't change; an upgrade publishes a new id. Recorded so that a provider
 * answering other code for the id fails, and so that the diff tool (sui-package-diff.ts) has the reviewed hashes.
 */
export interface SuiPackageRecord {
  readonly kind: 'sui-package';
  readonly id: string;
  readonly name: string;
  readonly network: ProgramNetwork;
  /** The package's id ("0x" and 64 lowercase hex characters). */
  readonly package: string;
  /** Its version (the object version: 1 for the first, one more per upgrade). */
  readonly version: string;
  /** Its object digest (base58). */
  readonly digest: string;
  /** Each module's bytecode sha256 (hex), by module name. */
  readonly modules: Readonly<Record<string, string>>;
  /** The linkage table, sorted by `original`: the dependency code it calls, fixed at publish. */
  readonly linkage: readonly SuiLinkageRecord[];
}

/**
 * A Sui package's `UpgradeCap` (0x2::package::UpgradeCap): whoever owns it can publish a new version. Its `version`
 * moves at once when Sodax upgrades, before the Config is switched to the new package: the check fails then.
 */
export interface SuiUpgradeCapRecord {
  readonly kind: 'sui-upgrade-cap';
  readonly id: string;
  readonly name: string;
  readonly network: ProgramNetwork;
  /** The cap's object id. */
  readonly cap: string;
  /** Its owner (an address: the recorded multisig). */
  readonly owner: string;
  /** Its fields: the latest package's id (an upgrade changes it), that package's version, the policy (0: any upgrade). */
  readonly package: string;
  readonly version: string;
  readonly policy: string;
  /**
   * The cap's object version (D1140's counter, for Sui): any upgrade or call with the cap moves it. Watched, not
   * compared: higher prints a notice; lower is a failure (a Sui object's version never goes down, so the answer is
   * stale or replayed).
   */
  readonly objectVersion: number;
}

/** A Sui object's owner as recorded: an address (or object) with its address, shared with its first shared version, or immutable. */
export type SuiOwnerRecord = { readonly kind: 'address' | 'object'; readonly address: string } | { readonly kind: 'shared'; readonly initialSharedVersion: string } | { readonly kind: 'immutable' };

/**
 * A Sui object a Sodax deposit or delivery rests on (a shared `Config` or `State`), an admin cap, or a dynamic field
 * the admin sets (an executor, a token's rate limit): its type, owner and the fields of its Move value that change
 * what it does. `fields` are compared as the provider's JSON gives them, type for type (a u64 is a string, a u8 a
 * number). `moving` names what moves with every message and is left out: a field (`conn_sn`), or one key of an
 * object field (`receipts.size`: the table's size moves, its `id` is compared). A field in neither, or one gone,
 * fails the check: the type pins the layout, so a field can only appear with an upgrade or a wrong answer.
 */
export interface SuiObjectRecord {
  readonly kind: 'sui-object';
  readonly id: string;
  readonly name: string;
  readonly network: ProgramNetwork;
  readonly object: string;
  /** The Move type. */
  readonly type: string;
  readonly owner: SuiOwnerRecord;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly moving: readonly string[];
  /**
   * The object version read when recorded. A read below it fails (stale or replayed). With `watch` (an admin cap,
   * which only an admin call moves), a read above it prints a notice, or fails with `moveFails` (a cap whose powers
   * reach state the check can't read whole, or, as the asset manager's, can switch the package or add an executor);
   * without `watch` (a shared object every deposit moves), a read above it is expected.
   */
  readonly objectVersion: number;
  readonly watch: boolean;
  readonly moveFails?: boolean;
  /**
   * For a dynamic field: its parent, key type and key (BCS, hex). The record's own check derives `object` from them
   * offline (lib/sui-program-read.ts `suiDynamicFieldId`), so the id read is the one the parent's key names.
   */
  readonly dynamicField?: { readonly parent: string; readonly keyType: string; readonly key: string };
  /**
   * For a shared object: every dynamic field it has, listed whole on both providers (StateService/ListDynamicFields,
   * every page), sorted by `fieldId`. A field added, removed or changed fails the check, so an admin can't add a
   * second executor (or anything else) beside the recorded ones unseen. Required on every shared object (the record's
   * own check); `[]` when it has none.
   */
  readonly dynamicFields?: readonly SuiDynamicFieldRecord[];
}

/**
 * One dynamic field of a shared object as recorded: `field` (its value inside the field) or `object` (its value an
 * object of its own, `childId`); its object id; its name's Move type and BCS bytes (hex); its value's Move type.
 */
export interface SuiDynamicFieldRecord {
  readonly kind: 'field' | 'object';
  readonly fieldId: string;
  readonly nameType: string;
  readonly name: string;
  readonly valueType: string;
  readonly childId?: string;
  /**
   * Why this field's value needs no record of its own. Without it, the record's own check requires one: a
   * dynamic-field record at `fieldId` (a value field), or a record of the child (an object field), so the value is
   * read and compared on every run, not only the field's name and type. A waiver is a reviewed sentence, never blank.
   */
  readonly unread?: string;
}

/**
 * A Sui multisig address (Sodax's admin): its members and threshold. Checked offline: the address is a hash of
 * them (lib/sui-program-read.ts `suiMultisigAddress`), so no provider is asked and the keys can't change without the
 * address changing; an owner that is another address fails on that owner's record.
 */
export interface SuiMultisigRecord {
  readonly kind: 'sui-multisig';
  readonly id: string;
  readonly name: string;
  readonly network: ProgramNetwork;
  readonly address: string;
  readonly threshold: number;
  readonly members: readonly { readonly scheme: number; readonly signer: string; readonly weight: number }[];
}

export type SuiProgramRecord = SuiPackageRecord | SuiUpgradeCapRecord | SuiObjectRecord | SuiMultisigRecord;

/**
 * Solana mainnet (piece M6c), read over JSON-RPC (lib/solana-program-read.ts): its genesis hash, two providers of
 * different operators (both must answer and agree), and the most their latest finalized slots may differ by.
 */
export interface SolanaNetworkRecord {
  readonly kind: 'solana';
  readonly name: string;
  /** base58 of the genesis block's hash (getGenesisHash). */
  readonly genesisHash: string;
  /** The most the two providers' latest finalized slots, and their answers' slots, may differ by (about two minutes). */
  readonly maxHeightGap: number;
  /** JSON-RPC endpoints: exactly two, different operators. */
  readonly providers: readonly [ProgramProvider, ProgramProvider];
}

/**
 * An upgradeable Solana program: its program-data account (the loader's address for it, derived offline) holds the
 * code after a 45-byte head (kind 3, the slot the code was last deployed in, the upgrade authority). Any upgrade moves
 * the slot; `SetAuthority` changes the authority; both, the size and the code's sha256 are compared.
 */
export interface SolanaProgramRecord {
  readonly kind: 'solana-program';
  readonly id: string;
  readonly name: string;
  readonly network: ProgramNetwork;
  readonly program: string;
  readonly programData: string;
  readonly lastDeploySlot: number;
  /** null once frozen (still a change from a recorded authority). */
  readonly upgradeAuthority: string | null;
  /** The program-data account's whole size: the head and the code. */
  readonly size: number;
  /** sha256 of the code (every byte after the head), hex: what solana-program-keep.ts prints and writes. */
  readonly codeSha256: string;
}

/**
 * A Solana account a Sodax deposit or delivery rests on: its owning program, size, and its data decoded by `layout`
 * (lib/solana-program-read.ts decodeSolanaAccount) into `fields`, each compared as text. What moves with ordinary use
 * (a message counter, a balance, lamports) is not a field. `sha256` (all of the data) is compared too where nothing
 * in the account moves. With `notice`, a difference is a NOTICE for a person to read, never a failure (what nothing
 * reads, as a published interface); the sentence says why.
 */
export interface SolanaAccountRecord {
  readonly kind: 'solana-account';
  readonly id: string;
  readonly name: string;
  readonly network: ProgramNetwork;
  readonly address: string;
  /** The program that owns the account. */
  readonly owner: string;
  readonly layout: SolanaAccountLayout;
  readonly size: number;
  readonly fields: Readonly<Record<string, string>>;
  readonly sha256?: string;
  readonly notice?: string;
}

/**
 * A Squads v4 multisig (Sodax's upgrade authority is one of its vaults): who its members are and what each may do,
 * the threshold, the time lock, the config authority (none: the members change only by their own vote) and the rent
 * collector, compared. Each recorded vault is the multisig's address for that index, derived offline (no provider is
 * asked). The transaction index (one more per proposal) is watched, not compared: a move prints a NOTICE.
 */
export interface SolanaSquadsRecord {
  readonly kind: 'solana-squads';
  readonly id: string;
  readonly name: string;
  readonly network: ProgramNetwork;
  readonly multisig: string;
  readonly creator: string;
  readonly configAuthority: string | null;
  readonly threshold: number;
  readonly timeLock: number;
  readonly rentCollector: string | null;
  /** Permissions: a mask of 1 (initiate), 2 (vote), 4 (execute). */
  readonly members: readonly { readonly member: string; readonly permissions: number }[];
  readonly vaults: readonly { readonly index: number; readonly address: string }[];
  readonly transactionIndex: number;
}

export type SolanaRecord = SolanaProgramRecord | SolanaAccountRecord | SolanaSquadsRecord;

/**
 * A partner the Tech Lead trusts with its own code (decided 2026-12-21): its programs, SDK and contracts get no security
 * review of their own. A record that names one is still read and compared as any other, but a difference in it (an
 * upgrade, other code, a new owner, a settings change) is a note for a person to read ("Note (trusted partner)"),
 * never a failure: it doesn't fail the check, block a deploy or alert. A record that names none (Circle's or Tether's
 * tokens, Permit2, NEAR, Journear's own contracts, anyone else's program) fails on any difference, as before.
 */
export type TrustedPartner = 'sodax';

/** Who the record trusts with this program, when anyone: absent, a difference fails the check. */
export interface TrustField {
  readonly trusted?: TrustedPartner;
}

/**
 * Whether a record is a trusted partner's: an allow-list, exactly `'sodax'`. Any other value (false, null, another
 * name, however it got there) is untrusted, so its differences fail.
 */
export const isTrusted = (p: { readonly trusted?: unknown }): boolean => p.trusted === 'sodax';

export type ProgramRecord = (EvmProxyRecord | SafeRecord | EvmPointedCodeRecord | EvmStorageRecord | EvmKeyRecord | StellarContractRecord | SuiProgramRecord | SolanaRecord) & TrustField;

export type ProgramNetworkRecord = EvmNetworkRecord | StellarNetworkRecord | SuiNetworkRecord | SolanaNetworkRecord;

/** The record, over its own networks `N` (by default any keys: the check reads whichever the record has). */
export interface ReviewedProgramRecord<N extends Readonly<Record<ProgramNetwork, ProgramNetworkRecord>> = Readonly<Record<ProgramNetwork, ProgramNetworkRecord>>> {
  /**
   * Every network a program is on, by the record's own key. The check reads the EVM ones first, then the Stellar ones,
   * each in the order listed here. A program on a key that isn't here, or on a network of the other kind, fails.
   */
  readonly networks: N;
  readonly programs: readonly ProgramRecord[];
  /** When and where the values were read: the check's own run, from both providers, per network. */
  readonly read: { readonly date: string; readonly at: Readonly<Record<keyof N & string, number>>; readonly by: string };
  /** Where each program's address and role come from (the values themselves come from the chain). */
  readonly sources: readonly string[];
}

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const SODAX_SAFE = '0x36bb43bed1338ab7d9f07e06bf5e330d4fdbfd6f';
/** Safe v1.4.1's L2 singleton, the same on Sonic and every EVM spoke but Ethereum (a network whose Safe runs another singleton passes its own). */
export const SAFE_L2_141 = '0x29fcb43b46531bca003ddc8fcb67ffe91900c762';
/** Safe v1.4.1's L1 singleton (`Safe`, not `SafeL2`): Ethereum's Safe runs it (read 2026-12-16, both providers). */
const SAFE_L1_141 = '0x41675c099f32341bf84bfc5382af534df5c7461a';
/** The Safe's fallback handler on each EVM network (read 2026-12-15, the other spokes' 2026-12-16; both providers). */
const SAFE_FALLBACK_HANDLER = '0xfd0732dc9e303f09fcef3a7388ad10a83459ec99';
/** The Safe proxy's runtime code hash (the same proxy bytecode on each EVM network). */
const SAFE_PROXY_CODE_HASH = '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c';
/** The Sodax proxies' own runtime code hash (one proxy bytecode on each EVM network; Ethereum's asset manager excepted). */
const ERC1967_PROXY_CODE_HASH = '0x139b461b244cad2a51fd5729ee294b015238127b1a0a192a85c4265403f1d5b2';
/** Ethereum's asset manager proxy: another 163-byte build (read 2026-12-16, both providers). */
const ETHEREUM_AM_PROXY_CODE_HASH = '0x8d6d750f0a3fce67da8a2d4287d0594899a12fb6ed5eb3e7ce4089045479929d';
/** Sodax's message layer (`connection()`, ConnectionV3): one address on Sonic and every EVM spoke but BNB Chain, a 170-byte UUPS proxy. */
const MESSAGE_LAYER = '0x4555ac13d7338d9e671584c1d118c06b2a3c88ed';
const MESSAGE_LAYER_PROXY_CODE_HASH = '0xe0073784e2bba9f7297fed4c51cbdb17bd3415678bc1e066ca152a8825f6249a';
/** BNB Chain's message layer: its own address (@sodax/types lists it), the same 170-byte proxy build. */
const BNB_MESSAGE_LAYER = '0xa143488cdc5b74b366231e6a4d5a55a2d9dc8484';
/** Ethereum's message layer proxy: the same address, another build (212 bytes; read 2026-12-16, both providers). */
const ETHEREUM_MESSAGE_LAYER_PROXY_CODE_HASH = '0x6a9932783b5aaed2c0c4dbe19333293cce38dbdea716ee6be67a277d91c3493b';
/** The message validators (read 2026-12-16): the first two are also every EVM spoke's whole set. */
const VALIDATOR_A = '0xdcade7fa0ab482a7e6de2eb2d8f7b1ed9174b7c1';
const VALIDATOR_B = '0x711572af5a92bdafc97c65ea3f6b2619703038a2';
const VALIDATOR_C = '0xbd487bb6e3628e6ebc4f3526de20b3091f87a69a';
/** A storage word holding an address, or a number. */
const addressWord = (a: string): string => `0x${a.slice(2).padStart(64, '0')}`;
const numberWord = (n: number): string => `0x${n.toString(16).padStart(64, '0')}`;
const ZERO_WORD = numberWord(0);

const SAFE_OWNERS = [
  '0x0a3bfacee82650fd7e538829842aae97c40c8bb2',
  '0x749b50a054fe23b497f10850239e50335247f030',
  '0x7e9b330385f142b85b7b0858ae8bf917cdf3e5d8',
  '0x9920c45570dc76acb48b215308b7d3791e3518ce',
] as const;

/** The hub asset manager's proxy on Sonic: the owner of every hub asset token. */
const HUB_ASSET_MANAGER = '0x60c5681bd1db4e50735c4ca3386005a4ba4937c0';
/**
 * Sodax's hub manager on Sonic: the contract the Solana and Sui rate limits take their admin messages from (their
 * `hubManager`), and its owner, one plain key (no code; their `hubAdmin`). The Tech Lead accepted that key as a known
 * risk (2026-12-21): the one proxy whose owner is neither a Safe nor a recorded proxy (lib/reviewed-programs-check.ts
 * PLAIN_KEY_OWNER holds the exception to this record and this owner).
 */
export const HUB_MANAGER = '0x84173cb4dc74686fd15054edc7ade9bd3b66cb77';
export const HUB_ADMIN = '0x6be3a4afbd5983604385bcba71aaa3645918e2e2';
/** `hubSigners` in the Solana and Sui rate-limit states: an ordinary account on Sonic, its powers there unread. */
export const HUB_SIGNERS = '0x8fef11ba874bc63f39df816369bf72ac414eea89';
/** The hub wallet factory's proxy on Sonic: its slot 0 names the hub wallet's code. */
const HUB_WALLET_FACTORY = '0xa0ed3047d358648f2c0583b415cffca571fdb544';
/** The hub asset tokens' implementation and its runtime code hash (one for all six; read 2026-12-16, both providers). */
const HUB_ASSET_IMPLEMENTATION = '0xaecbee3f1e3dfdf819357a4537da8d00f4140f07';
const HUB_ASSET_IMPLEMENTATION_CODE_HASH = '0x4e1035f904911a8d2d7c7ac43de6903ca9577b85589a3c702faf1ed910dc62c0';
/** The hub asset tokens' own proxy code: two 163-byte builds, one for the EURC pair and one for the other four. */
const HUB_ASSET_PROXY_CODE_HASH = '0xe02035ad941394e94fb4c4997c7d582c39e9248a55320e87003b248cb2b8f442';
const HUB_ASSET_EURC_PROXY_CODE_HASH = '0x60e4e91a18d9ef4bc48f6a6145691777fcc03c6f805c59455d69c23fd808d6a6';

/** Sodax's Sui admin: a 2-of-4 multisig (D1169's plan, section "Read-only reads"); it owns every Sui cap below. */
const SODAX_SUI_MULTISIG = '0x06b9841e882aeb5dd1ea2c67256d8667110acfe19031140be209fd04d4ee6c79';
/** Sodax's Sui asset manager: the reviewed package (version 11) and the first package of its line (version 1, where its types live). */
const SUI_AM_PACKAGE = '0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72';
const SUI_AM_ORIGINAL = '0xa17a409164d1676db71b411ab50813ba2c7dd547d2df538c699049566f1ff922';
/** The connection's (Sodax's message layer on Sui) first package, and the rate limits'. */
const SUI_CONNECTION_ORIGINAL = '0xf3b1e696a66d02cb776dc15aae73c68bc8f03adcb6ba0ec7f6332d9d90a6a3d2';
const SUI_RATE_LIMITS_ORIGINAL = '0x4a25336d949648eddf4b5cf78e46d67bc529efffe4a5cca5169164116a56ea48';

/** The asset manager's Config, the rate limits' state and its per-token table, and the one executor (Sui). */
const SUI_CONFIG = '0xcb7346339340b7f8dea40fcafb70721dc2fcfa7e8626a89fd954d46c1f928b61';
const SUI_RATE_LIMITS_STATE = '0x63f2e2cca8c11993af03c66672a19461ab336f10d5ccbaea15aadb807df774eb';
const SUI_LIMITS_TABLE = '0x8ebbf2aaefc2f0bd7785ac8b8e1d6193b5a276034c81b02ea4b0fd52f85cc087';
const SUI_EXECUTOR = '0x03008bd97a9af82c038d924823959e2277de480cd9ae735e12eef812ecf258f5';
/** The asset manager's version 9 package, where `ExecutorKey` was first defined. */
const SUI_AM_V9 = '0xe5f0bfc0dcb121b5130e05f6739b4d82431580ae8b0302640a022be0de771845';
const STRING_TYPE = '0x0000000000000000000000000000000000000000000000000000000000000001::string::String';

// Solana (piece M6c): Sodax's programs and the accounts the record names more than once.
const SOLANA_AM = 'AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH';
const SOLANA_AM_CONFIG = '5FnNTHFrcZGmbNtzVCBexxY5LEFYJY93C2xrLRsRyBkL';
const SOLANA_CONNECTION = 'GxS8i6D9qQjbSeniD487CnomUxU2pXt6V8P96T6MkUXB';
/** The rate-limit program the asset manager's config names (Sodax's SDK names an older, closed one). */
const SOLANA_RATE_LIMIT = 'Dv2eWUQmZ5vqqLvvPMq7Z54tW3eAwJ5chAeXYWYnmCPk';
const SOLANA_RATE_LIMIT_STATE = 'DhbJQ5MR47go6B9NVemCeePqtA28DC5EHJGLMt97jeQ6';
/** Sodax's Squads v4 multisig, and its vault 0: the upgrade authority and owner of everything below. */
const SOLANA_MULTISIG = 'c76Nx76gEMd82nTvHxpvvVfk3cdtu4g6hyeY51ySTmE';
const SOLANA_VAULT = '5eJYXYhqxsTgBZmp7CJkoBQpRe2bEWnQZdT3iwaqh715';
const SOLANA_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SOLANA_SYSTEM_PROGRAM = '11111111111111111111111111111111';
/** The one plain key that can rewrite the programs' published interfaces (and nothing else). */
const SOLANA_INTERFACE_AUTHORITY = 'HEtNFmfHts8Wh3tCjLnx57YsdhH1V8S2wDUL7wZVLmQv';

const solanaProgram = (r: Omit<SolanaProgramRecord, 'kind' | 'network' | 'upgradeAuthority'> & { upgradeAuthority?: string | null }): SolanaProgramRecord => ({ kind: 'solana-program', network: 'solana', upgradeAuthority: SOLANA_VAULT, ...r });
const solanaAccount = (r: Omit<SolanaAccountRecord, 'kind' | 'network' | 'fields'>): Omit<SolanaAccountRecord, 'fields'> => ({ kind: 'solana-account', network: 'solana', ...r });
const idl = (r: { id: string; name: string; address: string; owner: string; size: number; length: number; sha256: string }): SolanaAccountRecord => ({
  kind: 'solana-account',
  network: 'solana',
  id: r.id,
  name: r.name,
  address: r.address,
  owner: r.owner,
  layout: 'anchor-idl',
  size: r.size,
  fields: { authority: SOLANA_INTERFACE_AUTHORITY, length: String(r.length), rest: `${r.size - 44 - r.length} zero bytes` },
  sha256: r.sha256,
  notice: 'A published interface: nothing reads it, and its key can rewrite only it, never the code.',
});

/**
 * One token's rate limit on Sui: the rate limits' table entry (a dynamic field `String -> RateLimitConfig` of the
 * token table) for the token's type name. Its id is derived offline from the table and the key.
 */
const tokenLimit = (r: { id: string; name: string; token: string; object: string; limit: { max_available: string; rate_per_second: string }; objectVersion: number }): SuiObjectRecord => ({
  kind: 'sui-object',
  id: r.id,
  name: r.name,
  network: 'sui',
  object: r.object,
  type: `0x0000000000000000000000000000000000000000000000000000000000000002::dynamic_field::Field<${STRING_TYPE},${SUI_RATE_LIMITS_ORIGINAL}::rate_limits::RateLimitConfig>`,
  owner: { kind: 'object', address: SUI_LIMITS_TABLE },
  // The limit itself (the most that can be out, and how fast it refills: base units); what is available now and when
  // it was last used move with every payout.
  fields: { id: r.object, name: r.token, value: r.limit },
  moving: ['value.available', 'value.last_updated'],
  objectVersion: r.objectVersion,
  watch: false,
  dynamicField: { parent: SUI_LIMITS_TABLE, keyType: STRING_TYPE, key: suiStringKey(r.token) },
});
/** A linked package's UpgradeCap, owned by the multisig: version 2 of its line, policy 0 (read 2026-12-18). */
const linkedCap = (r: { id: string; name: string; cap: string; package: string; objectVersion: number }): SuiUpgradeCapRecord => ({ kind: 'sui-upgrade-cap', network: 'sui', owner: SODAX_SUI_MULTISIG, version: '2', policy: '0', ...r });
/** An admin cap on Sui owned by Sodax's multisig: its only field is its id; its object version is watched. */
const suiCap = (r: { id: string; name: string; object: string; type: string; objectVersion: number }): SuiObjectRecord => ({
  kind: 'sui-object',
  network: 'sui',
  ...r,
  owner: { kind: 'address', address: SODAX_SUI_MULTISIG },
  fields: { id: r.object },
  moving: [],
  watch: true,
});

const proxy = (r: Omit<EvmProxyRecord, 'kind' | 'owner' | 'eip1967Admin' | 'eip1967Beacon'> & { owner?: string }): EvmProxyRecord => ({ kind: 'evm-proxy', ...r, owner: r.owner ?? SODAX_SAFE, eip1967Admin: ZERO_ADDRESS, eip1967Beacon: ZERO_ADDRESS });
/**
 * A spoke asset manager's own settings (PR 509's security review): the Safe re-points `connection` (`setConnection`)
 * and `rateLimit` (`setRateLimit`) with no upgrade, and a message layer that takes any message would then release the
 * spoke's deposits. Slots from the verified source (SpokeAssetManager, Sourcify exact match for Base's implementation;
 * Ethereum's build declares the same four, a match): OpenZeppelin v5's bases keep their state in namespaced slots, so
 * its own variables start at slot 0. Each word equals its getter at the block read (eth_call, 2026-12-16).
 */
const spokeSettings = (network: ProgramNetwork, r: { assetManager: string; connection: string; rateLimit: string }): EvmStorageRecord => ({
  kind: 'evm-storage',
  id: `sodax-asset-manager-settings-${network}`,
  name: 'Sodax Asset Manager settings',
  network,
  contract: r.assetManager,
  layout:
    'SpokeAssetManager as verified on Sourcify (Base’s implementation, exact match): slot 0 `connection` (the message layer it takes deliveries from; owner-only `setConnection`), slot 1 `rateLimit` (the contract every withdrawal asks; owner-only `setRateLimit`), slot 2 `hubAssetManager` (bytes, 20 bytes kept in the slot with length 40 in its last byte; no setter), slot 3 `hubChainId` (no setter). OpenZeppelin v5’s Ownable2Step, UUPS and ReentrancyGuard keep their state in namespaced slots, so these four start at 0. Each word equals its getter (eth_call) at the block read.',
  words: [
    { label: 'connection', slot: '0x0', value: addressWord(r.connection) },
    { label: 'rateLimit', slot: '0x1', value: addressWord(r.rateLimit) },
    { label: 'hubAssetManager', slot: '0x2', value: `0x${HUB_ASSET_MANAGER.slice(2)}${'0'.repeat(22)}28` },
    { label: 'hubChainId', slot: '0x3', value: numberWord(146) },
  ],
});
/**
 * The rate-limit contract a spoke asset manager's `rateLimit` names: a UUPS proxy owned by the Safe, called by every
 * withdrawal (`verifyWithdraw`). Its address and implementation read from the chain (not in `@sodax/types`).
 */
const rateLimit = (network: ProgramNetwork, r: { proxy: string; implementation: string; implementationCodeHash: string; proxyCodeHash?: string }): EvmProxyRecord =>
  proxy({ id: `sodax-rate-limit-${network}`, name: 'Sodax rate limit', network, proxy: r.proxy, proxyCodeHash: r.proxyCodeHash ?? ERC1967_PROXY_CODE_HASH, implementation: r.implementation, implementationCodeHash: r.implementationCodeHash });
/** A hub asset token on Sonic: a UUPS proxy owned by the hub asset manager (the Safe upgrades it through `upgradeToken`). */
const hubAsset = (r: { id: string; name: string; proxy: string; proxyCodeHash: string }): EvmProxyRecord =>
  proxy({ ...r, network: 'sonic', implementation: HUB_ASSET_IMPLEMENTATION, implementationCodeHash: HUB_ASSET_IMPLEMENTATION_CODE_HASH, owner: HUB_ASSET_MANAGER });
/**
 * The owner Safe's record on one EVM network of the record: `nonce` is its transaction counter (slot 5) as last
 * accepted, `singleton` its slot 0 (the code the Safe runs; Safe v1.4.1's L2 singleton unless given).
 */
const safe = (network: ProgramNetwork, { nonce, singleton = SAFE_L2_141 }: { nonce: number; singleton?: string }): SafeRecord => ({
  kind: 'evm-safe',
  id: `sodax-owner-safe-${network}`,
  network,
  address: SODAX_SAFE,
  codeHash: SAFE_PROXY_CODE_HASH,
  singleton,
  threshold: 3,
  owners: SAFE_OWNERS,
  modules: [],
  guard: ZERO_ADDRESS,
  fallbackHandler: SAFE_FALLBACK_HANDLER,
  nonce,
});

const NETWORKS = {
  sonic: {
    kind: 'evm',
    name: 'Sonic',
    chainId: 146,
    // Sonic: about 1.7 s a block on 2026-12-15.
    maxHeightGap: 60,
    providers: [
      { url: 'https://rpc.soniclabs.com', operator: 'Sonic Labs' },
      { url: 'https://sonic-rpc.publicnode.com', operator: 'Allnodes (PublicNode)' },
      // A third, so Sonic stays checked when Sonic Labs' own RPC can't be reached from here: at least two of the three
      // must answer and every answer agree. Tenderly's public gateway since 2026-12-21 (dRPC before, off dRPC once its
      // free tier rate-limited the office IP): read that day, chain 146 and the same block hash as PublicNode.
      { url: 'https://sonic.gateway.tenderly.co', operator: 'Tenderly' },
    ],
  },
  base: {
    kind: 'evm',
    name: 'Base',
    chainId: 8453,
    // Base: about 0.2 s a block between the reads of 2026-12-15 and 2026-12-16 (614,289 blocks in 34 hours), so 60
    // blocks is about 12 s, not the two minutes first meant: stricter, left as it is.
    maxHeightGap: 60,
    providers: [
      { url: 'https://mainnet.base.org', operator: 'Coinbase (Base)' },
      { url: 'https://base-rpc.publicnode.com', operator: 'Allnodes (PublicNode)' },
    ],
  },
  stellar: {
    kind: 'stellar',
    name: 'Stellar',
    networkPassphrase: 'Public Global Stellar Network ; September 2015',
    // Stellar: about 5 s a ledger.
    maxHeightGap: 24,
    providers: [
      { url: 'https://soroban-rpc.mainnet.stellar.gateway.fm', operator: 'Gateway.fm' },
      { url: 'https://rpc.lightsail.network', operator: 'Lightsail Network' },
    ],
  },
  arbitrum: {
    kind: 'evm',
    name: 'Arbitrum',
    chainId: 42161,
    // Arbitrum: about 0.27 s a block between the reads of 2026-12-16 (52,024 blocks in about 3.9 hours), so 480 blocks
    // is about two minutes.
    maxHeightGap: 480,
    providers: [
      // Offchain Labs' public endpoint answers on /rpc only (its root redirects).
      { url: 'https://arb1.arbitrum.io/rpc', operator: 'Offchain Labs (Arbitrum)' },
      { url: 'https://arbitrum-one-rpc.publicnode.com', operator: 'Allnodes (PublicNode)' },
    ],
  },
  // Piece F4. Each gap is about two minutes of blocks, from the blocks read about 16:05Z and 20:40Z on 2026-12-16.
  optimism: {
    kind: 'evm',
    name: 'Optimism',
    chainId: 10,
    // Optimism: 2 s a block (8,180 blocks in about 4.6 hours).
    maxHeightGap: 60,
    providers: [
      { url: 'https://mainnet.optimism.io', operator: 'OP Labs (Optimism)' },
      { url: 'https://optimism-rpc.publicnode.com', operator: 'Allnodes (PublicNode)' },
    ],
  },
  polygon: {
    kind: 'evm',
    name: 'Polygon',
    chainId: 137,
    // Polygon: about 1.5 s a block (10,913 blocks in about 4.6 hours). Tenderly is the second operator since 2026-12-21
    // (dRPC before, D1131 point 5): read that day, the same block hash, Asset Manager code and implementation slot as
    // PublicNode. polygon-rpc.com refused (its backing key disabled).
    maxHeightGap: 80,
    providers: [
      { url: 'https://polygon.gateway.tenderly.co', operator: 'Tenderly' },
      { url: 'https://polygon-bor-rpc.publicnode.com', operator: 'Allnodes (PublicNode)' },
    ],
  },
  bnb: {
    kind: 'evm',
    name: 'BNB Chain',
    chainId: 56,
    // BNB Chain: about 0.45 s a block (36,384 blocks in about 4.6 hours).
    maxHeightGap: 270,
    // Its message layer is its own address, not the hub's (@sodax/types `addresses.connection`).
    messageLayer: BNB_MESSAGE_LAYER,
    providers: [
      { url: 'https://bsc-dataseed.bnbchain.org', operator: 'BNB Chain' },
      { url: 'https://bsc-rpc.publicnode.com', operator: 'Allnodes (PublicNode)' },
    ],
  },
  avalanche: {
    kind: 'evm',
    name: 'Avalanche',
    chainId: 43114,
    // Avalanche C-Chain: about 0.95 s a block (17,422 blocks in about 4.6 hours).
    maxHeightGap: 125,
    providers: [
      // Ava Labs' public endpoint answers on its C-Chain path only.
      { url: 'https://api.avax.network/ext/bc/C/rpc', operator: 'Ava Labs (Avalanche)' },
      { url: 'https://avalanche-c-chain-rpc.publicnode.com', operator: 'Allnodes (PublicNode)' },
    ],
  },
  ethereum: {
    kind: 'evm',
    name: 'Ethereum',
    chainId: 1,
    // Ethereum: 12 s a block. Tenderly is the second operator since 2026-12-21 (dRPC before, D1131 point 5): read that
    // day, the same block hash, Asset Manager code and implementation slot as PublicNode.
    maxHeightGap: 10,
    providers: [
      { url: 'https://ethereum-rpc.publicnode.com', operator: 'Allnodes (PublicNode)' },
      { url: 'https://mainnet.gateway.tenderly.co', operator: 'Tenderly' },
    ],
  },
  // Piece M5c: Sui mainnet, read over gRPC-web (M2's pair: Mysten and Suiscan, docs/operations.md "Switch-on step for
  // `sui.mainnet`"). About 0.25 s a checkpoint on 2026-12-18, so 480 checkpoints is about two minutes.
  sui: {
    kind: 'sui',
    name: 'Sui',
    chainIdentifier: '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S',
    maxHeightGap: 480,
    providers: [
      { url: 'https://fullnode.mainnet.sui.io', operator: 'Mysten Labs' },
      { url: 'https://rpc-mainnet.suiscan.xyz', operator: 'Blockberry (Suiscan)' },
    ],
  },
  // Piece M6c: Solana mainnet, read over JSON-RPC at the finalized commitment (the M6 plan's pair: PublicNode and the
  // Solana Foundation, whose endpoint refuses browsers but not a script). About 0.4 s a slot, so 300 slots is about
  // two minutes.
  solana: {
    kind: 'solana',
    name: 'Solana',
    genesisHash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    maxHeightGap: 300,
    providers: [
      { url: 'https://solana-rpc.publicnode.com', operator: 'Allnodes (PublicNode)' },
      { url: 'https://api.mainnet-beta.solana.com', operator: 'Solana Foundation' },
    ],
  },
} satisfies Readonly<Record<ProgramNetwork, ProgramNetworkRecord>>;

/**
 * The Squads v4 program itself, whose code decides what Sodax's Solana multisig lets its members do: new code there
 * could move everything the vault holds with no vote. Squads Protocol's, not Sodax's, so it isn't trusted: any
 * difference fails the check, a note never. Read 2026-12-21 at about slot 484,039,117 from PublicNode and the Solana
 * Foundation, agreeing: frozen (no upgrade authority) since it was last deployed, in slot 302,582,236, so nothing
 * should ever change; any change fails.
 */
const SQUADS_V4_PROGRAM_RECORD: ProgramRecord = solanaProgram({ id: 'squads-v4-program', name: 'Squads v4 multisig program', program: SQUADS_V4_PROGRAM, programData: 'Fy3YMJCvwbAXUgUM5b91ucUVA3jYzwWLHL3MwBqKsh8n', lastDeploySlot: 302_582_236, upgradeAuthority: null, size: 1_470_461, codeSha256: 'dec8d3e0fae58c7c8f2416e5f67c25e673f047afd6dd2bba4a47e0b29a01d34c' });

/**
 * Each of `records`, marked as owned by `partner` (its `trusted` field): every record in the list Sodax owns below.
 * A record of anyone else (a Circle or Tether token, Permit2) goes outside it, unmarked, so that it keeps failing on
 * any difference; test/reviewed-programs-trusted.test.ts holds every `sodax-` id marked and no other.
 */
const ownedBy = (partner: TrustedPartner, records: readonly ProgramRecord[]): ProgramRecord[] => records.map((r) => ({ ...r, trusted: partner }));

export const REVIEWED_PROGRAM_RECORD: ReviewedProgramRecord<typeof NETWORKS> = {
  networks: NETWORKS,
  // Every program in the two `ownedBy('sodax', …)` lists is Sodax's, all of them trusted; the Squads v4 program between
  // them is not (Squads Protocol's).
  programs: [
    ...ownedBy('sodax', [
    proxy({
      id: 'sodax-intents',
      name: 'Sodax Intents',
      network: 'sonic',
      proxy: '0x6382d6ccd780758c5e8a6123c33ee8f4472f96ef',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0x6695855f185e917b593d29b49fffeca02df6b512',
      implementationCodeHash: '0xf5b99b66c28ab974ffb041f3ae09cac9e3b422b04c78bbd7e36c14d60cdce4dd',
    }),
    // The router a Sonic user's own Sodax wallet derives from (sodaxSonicRouterWallet, SODAX_SONIC_ROUTER_READING):
    // read 2026-12-21 at Sonic blocks 84,401,151 (Sonic Labs) and 84,401,159 (PublicNode), agreeing. A changed
    // implementation could change that derivation, so a Sonic-start swap rests on it.
    proxy({
      id: 'sodax-sonic-wallet-router',
      name: 'Sodax Sonic Router',
      network: 'sonic',
      proxy: '0xc67c3e55c665e78b25dc9829b3aa5af47d914733',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0x6325cdcbfa700ce5bf662e273a65a54ad1d435fa',
      implementationCodeHash: '0x6f46bfb818e45977e78368d44c3226b475fe66d97a1d8b4c8bc70beb7a53f7d2',
    }),
    // The code every Sonic user's router wallet runs. Each wallet is a 379-byte proxy (`MinimalWalletProxy`) with the
    // router fixed in its code as its beacon: on every call it asks the router's `implementation()` (slot 0) and
    // delegates to the answer. So the owner Safe's `updateWalletImplementation` changes what every wallet does, the
    // ones already made included, in one transaction and with no upgrade of the router; this record is what sees it.
    {
      kind: 'evm-pointed-code',
      id: 'sodax-sonic-router-wallet',
      name: 'Sodax Sonic router wallet code',
      network: 'sonic',
      holder: '0xc67c3e55c665e78b25dc9829b3aa5af47d914733',
      slot: '0x0',
      implementation: '0x213de7fa4f664c3551bb040a8bdafab4513071fa',
      implementationCodeHash: '0xadefa2f090b587abfc8d4454a2cb35eb2eef3249cf2bc5a943b29a96249e94b2',
      upgradeOpcodes: [],
      immutable:
        'Read 2026-12-21 at Sonic block 84,401,945 from both providers: the 1,304-byte runtime code (`SonicWallet`, solc 0.8.28; the source SonicScan shows as an exact match compiles to these bytes, the `factory` immutable apart) has no DELEGATECALL, CALLCODE, SELFDESTRUCT, CREATE or CREATE2 and writes no storage. Its three functions: `executeCalls` (only the router may call it), `factory()` (the router) and `registerMe()` (anyone: one fixed call to Sonic’s fee registry, no value). The 379-byte proxy in front of it answers `beacon()` (the router) itself and delegates every other call with data.',
    },
    // Who is about to own the router (OpenZeppelin v5 Ownable2Step): the owner names a pending owner in one
    // transaction (`transferOwnership`) and that address takes over with a second (`acceptOwnership`). The proxy
    // record above compares the owner; this word shows the step before it.
    {
      kind: 'evm-storage',
      id: 'sodax-sonic-wallet-router-settings',
      name: 'Sodax Sonic Router settings',
      network: 'sonic',
      contract: '0xc67c3e55c665e78b25dc9829b3aa5af47d914733',
      layout:
        'SonicRouterWalletFactory (solc 0.8.28; the source SonicScan shows as an exact match compiles to the deployed code, metadata hashes apart): OpenZeppelin v5’s bases keep their state in namespaced slots, so its own variables start at slot 0 (`implementation`, the wallet code: the `sodax-sonic-router-wallet` record) and slot 1 (`blocked`, a mapping of addresses the owner bars from `route`: not watched, a key at a time is all a read can see). `pendingOwner` is the first word of Ownable2Step’s namespace, keccak256(abi.encode(uint256(keccak256("openzeppelin.storage.Ownable2Step")) - 1)) & ~bytes32(uint256(0xff)); it equals `pendingOwner()` at the block read (eth_call, 2026-12-21, block 84,401,945, both providers).',
      words: [{ label: 'pendingOwner', slot: '0x237e158222e3e6968b72b9db0d8043aacf074ad9f650f0d1606b4d82ee432c00', value: `0x${'0'.repeat(64)}` }],
    },
    proxy({
      id: 'sodax-hub-asset-manager',
      name: 'Sodax Hub Asset Manager',
      network: 'sonic',
      proxy: HUB_ASSET_MANAGER,
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0xe2cac39dc98b690e96aa0926ed48dbc8933b427b',
      implementationCodeHash: '0x63232785591059f647154aa606ca0e551a6876c277282ef506d587b992ebd8ca',
    }),
    proxy({
      id: 'sodax-hub-wallet-factory',
      name: 'Sodax Hub Wallet Factory',
      network: 'sonic',
      proxy: HUB_WALLET_FACTORY,
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0x0b45be992010f95d428c03cc67751827ed65cf9a',
      implementationCodeHash: '0xaaebc7a3da6ecbfda790ee44d350b042dc2d4ffbf74ef8af25a27a93a5537492',
    }),
    {
      kind: 'evm-pointed-code',
      id: 'sodax-hub-wallet',
      name: 'Sodax hub wallet code',
      network: 'sonic',
      holder: HUB_WALLET_FACTORY,
      slot: '0x0',
      implementation: '0xb4c26d67f2d35c96e87cc6f074bdc8b1905fb59e',
      implementationCodeHash: '0xd536175051ea717f333eeb215cd711c02c10fb615654eda98cbbd22267a11084',
      upgradeOpcodes: [],
      immutable:
        'Read 2026-12-16 at Sonic block 84,194,412 from both providers: the 7,502-byte runtime code, disassembled (PUSH data skipped), has no DELEGATECALL, CALLCODE, SELFDESTRUCT, CREATE or CREATE2; its EIP-1967 implementation, admin and beacon slots and its Ownable slot are zero; `proxiableUUID()` reverts. `implementation()` on the factory (eth_call) answers its slot 0 at the same block. This covers the code only, not what it obeys: its `recvMessage` runs calls for the hub asset manager’s MPC caller (`setMpcCaller`) once that manager’s `relayMode` for the source chain is MPC (`setRelayMode`), one Safe transaction with no upgrade. Each network’s `relayMode` (`[30]`, `[27]`, `[23]`, `[24]`, `[5]`, `[4]`, `[6]`, `[2]`) is watched in `sodax-hub-asset-manager-settings`; the MPC caller itself is not (a mapping by address).',
    },
    {
      kind: 'evm-storage',
      id: 'sodax-hub-asset-manager-settings',
      name: 'Sodax Hub Asset Manager settings',
      network: 'sonic',
      contract: HUB_ASSET_MANAGER,
      layout:
        'AssetManager at implementation 0xe2cac39d…b427b: slot 0 `connection`, slot 1 `walletFactory`, slot 3 `spokeAssetManager` (mapping(uint256 => bytes)), slot 4 `assets` (mapping(uint256 => mapping(bytes => address))), slot 8 `relayMode` (mapping(uint256 => uint8)). Each slot read 2026-12-16 from both providers and equal to the getter (`connection()`, `walletFactory()`, `spokeAssetManager(c)`, `assets(c, token)`, `relayMode(c)`, eth_call) at the same block. Relay chain 30 is Base, 27 Stellar, 23 Arbitrum, 24 Optimism, 5 Polygon, 4 BNB Chain, 6 Avalanche, 2 Ethereum (the spokes’ words read 2026-12-16 UTC the same way); an EVM token key is its 20 bytes, a Stellar one the 40-byte ScVal XDR of its contract address.',
      words: [
        { label: 'connection', slot: '0x0', value: addressWord(MESSAGE_LAYER) },
        { label: 'walletFactory', slot: '0x1', value: addressWord(HUB_WALLET_FACTORY) },
        // 0 is the message layer; a non-zero mode lets the MPC caller drive deposits and hub wallets for that chain.
        { label: 'relayMode[30]', slot: '0x8ff154b69b3b40c11effaf182586e40eb0e8eab5c2d51945cbe34b1b0bcf6e28', value: ZERO_WORD },
        { label: 'relayMode[27]', slot: '0xa7061849acf4dd50ca004db0f3783d22ac4c1e6e6ac4087d7aeaa0345df7c87b', value: ZERO_WORD },
        { label: 'relayMode[23]', slot: '0x69dd648f27f59b1ee254e03cc0e7f3101ebd5768b9ab5a13693b554f528fc0c5', value: ZERO_WORD },
        { label: 'relayMode[24]', slot: '0x83ba890607818823e46eb1e5ed8f7282277ac60de8c863727688b48d92a8da6d', value: ZERO_WORD },
        { label: 'relayMode[5]', slot: '0x91238f30f286c9a1c6e901c4eda3b214c381c846e3dbe48df95c21488e8e1fdb', value: ZERO_WORD },
        { label: 'relayMode[4]', slot: '0x9321edea6e3be4df59a344b401fab4f888b556fda1f954244cff9204bad624b8', value: ZERO_WORD },
        { label: 'relayMode[6]', slot: '0x13acf3fc7bed94759963f076d5d3443d88732026bffc8253bdf4a6e65f21ecc5', value: ZERO_WORD },
        { label: 'relayMode[2]', slot: '0x6add646517a5b0f6793cd5891b7937d28a5b2981a5d88ebc7cd776088fea9041', value: ZERO_WORD },
        // Sui (relay 21; piece M5d): read 2026-12-18 at Sonic block 84,264,068 from both providers, agreeing.
        { label: 'relayMode[21]', slot: '0xb29f796e1978e2043677a1f0396c8f9106e30db6bae4734a9de4f7fffa6f3fb8', value: ZERO_WORD },
        // Solana (relay 1; piece M6c): read 2026-12-18 at Sonic block 84,276,509 from PublicNode and dRPC, agreeing.
        { label: 'relayMode[1]', slot: '0xad67d757c34507f157cacfa2e3153e9f260a2244f30428821be7be64587ac55f', value: ZERO_WORD },
        // Short bytes (20): the data and its length (2 × 20) in one word.
        { label: 'spokeAssetManager[30]', slot: '0x6117fee2f1274e1b392d2c3fe842478040a980d896757f38cbfe2ceebfa9f55f', value: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3000000000000000000000028' },
        // Long bytes (40, the Stellar asset manager's ScVal XDR): 2 × 40 + 1 in the slot, the data at keccak256(slot).
        { label: 'spokeAssetManager[27]', slot: '0x925be0b447003e4366d6addf976a9e5448b14e56ca3733fe4a9ca6f86b0dcbd5', value: numberWord(81) },
        { label: 'spokeAssetManager[27] data 0', slot: '0xf3a936dc33bb0cc67a4651ad8c2348ed7796c0eb914256cbe821e659ab4df1d3', value: '0x00000012000000018c5dec1c13bc3d86e5229f7a88a2c855ff236083b2af290a' },
        { label: 'spokeAssetManager[27] data 1', slot: '0xf3a936dc33bb0cc67a4651ad8c2348ed7796c0eb914256cbe821e659ab4df1d4', value: '0x8bc160663bf6f563000000000000000000000000000000000000000000000000' },
        { label: 'spokeAssetManager[23]', slot: '0x0f0519a40093d7edad68f12e2ec868fdf92a03df1cbec3e035c987d6b218f2f4', value: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3000000000000000000000028' },
        { label: 'spokeAssetManager[24]', slot: '0xa3ddc4e8d053be09ec661eb04964a206cbd921c2c11fc03088857923bed1485a', value: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3000000000000000000000028' },
        { label: 'spokeAssetManager[5]', slot: '0x405aad32e1adbac89bb7f176e338b8fc6e994ca210c9bb7bdca249b465942250', value: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3000000000000000000000028' },
        { label: 'spokeAssetManager[4]', slot: '0x83ec6a1f0257b830b5e016457c9cf1435391bf56cc98f369a58a54fe93772465', value: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3000000000000000000000028' },
        { label: 'spokeAssetManager[6]', slot: '0xc69056f16cbaa3c616b828e333ab7d3a32310765507f8f58359e99ebb7a885f3', value: '0x5bdd1e1c5173f4c912cc919742fb94a55ecfaf86000000000000000000000028' },
        { label: 'spokeAssetManager[2]', slot: '0xc3a24b0501bd2c13a7e57f2db4369ec4c223447539fc0724a9d55ac4a06ebd4d', value: '0x39e77f86c1b1f3fbab362a82b49d2e86c09659b4000000000000000000000028' },
        // Sui: 149 bytes (a long `bytes`: 2 × 149 + 1 = 299), the UTF-8 text "0xa17a…f922::asset_manager::0xcb73…8b61": the
        // package where the asset manager's types were first published (the delivery's target type) and the `Config`.
        { label: 'spokeAssetManager[21]', slot: '0x94f2575c7592b1dfd5a8846a17482da7b0e38fb10c93880d74916c5f16792464', value: numberWord(299) },
        { label: 'spokeAssetManager[21] data 0', slot: '0x19a33e3511799d9c0109227281b7e4367fe564d69398721a7f7adfd0ff0a3f8c', value: '0x3078613137613430393136346431363736646237316234313161623530383133' },
        { label: 'spokeAssetManager[21] data 1', slot: '0x19a33e3511799d9c0109227281b7e4367fe564d69398721a7f7adfd0ff0a3f8d', value: '0x6261326337646435343764326466353338633639393034393536366631666639' },
        { label: 'spokeAssetManager[21] data 2', slot: '0x19a33e3511799d9c0109227281b7e4367fe564d69398721a7f7adfd0ff0a3f8e', value: '0x32323a3a61737365745f6d616e616765723a3a30786362373334363333393334' },
        { label: 'spokeAssetManager[21] data 3', slot: '0x19a33e3511799d9c0109227281b7e4367fe564d69398721a7f7adfd0ff0a3f8f', value: '0x3062376638646561343066636166623730373231646332666366613765383632' },
        { label: 'spokeAssetManager[21] data 4', slot: '0x19a33e3511799d9c0109227281b7e4367fe564d69398721a7f7adfd0ff0a3f90', value: '0x3661383966643935346434366331663932386236310000000000000000000000' },
        // Solana: 32 bytes (a long `bytes`: 2 × 32 + 1 = 65), the asset manager program's id; equal to the getter.
        { label: 'spokeAssetManager[1]', slot: '0xa15bc60c955c405d20d9149c709e2460f1c2d9a497496a7f46004d1772c3054c', value: numberWord(65) },
        { label: 'spokeAssetManager[1] data 0', slot: '0x2c644dcf44e265ba93879b2da89e1b16ab48fc5eb8e31bc16b0612d6da8463f1', value: '0x914cfa157e58723b0533b6c4c5161e94cf89bea4fba431eeaa2d7fb13c4a809c' },
        // What a deposit of each token mints on the hub (`overrideToken` re-points it).
        { label: 'assets[30][ETH]', slot: '0xc17aa066ad4087c6bd0a5a817dd9425f941370a971b89568f7daf6a4c0c1fe0e', value: addressWord('0x70178089842be7f8e4726b33f0d1569db8021faa') },
        { label: 'assets[30][USDC]', slot: '0xa8ee91b8b5881cdf7126af1e463c8d20576b1fd1596dc122af68f50b3c4e0297', value: addressWord('0x72e852545b024ddcbc5b70c1bcbdaa025164259c') },
        { label: 'assets[30][EURC]', slot: '0x03cce2394af1a49d8e2adc918736ca2aa3f42456cbc7a9d67ccd315fcab4d1f9', value: addressWord('0x228615a4e0cb4cb1a8931605301661db2782adb8') },
        { label: 'assets[27][XLM]', slot: '0x894d778b2de3c6a4454c701eb79e767dceee4446997e677c37bcbed75cc55116', value: addressWord('0x8ac68af223907fb1b893086601a3d99e00f2fa9d') },
        { label: 'assets[27][USDC]', slot: '0xd21fc6014cf8983dc6581025dea164d86a32e7ce206efd4f17497e6cd733f635', value: addressWord('0x348007b53f25a9a857ab8ea81ec9e3ccbcf440f2') },
        { label: 'assets[27][EURC]', slot: '0x4054ba8e5544d36f03f1b4a60654aba8ac93a334ccc66ff38419191af8294e1c', value: addressWord('0x93d5d2382f302fa78350c18b4df3ee0bd09b3945') },
        { label: 'assets[23][ETH]', slot: '0x11de9cc86bad71583a7d32680f25302de560b18cadd1e2985c9d2350a0a214b5', value: addressWord('0xdcd9578b51ef55239b6e68629d822a8d97c95b86') },
        { label: 'assets[23][USDC]', slot: '0x2f8911d0f435d6c9507b0247be768ff05a6a858a9bfdfd51ed2a7d8af86588a7', value: addressWord('0xdb7bda65c3a1c51d64dc4444e418684677334109') },
        { label: 'assets[24][ETH]', slot: '0x5b70d057047a08fd184df2827d5df35b4d2dd346a43d4289be3b11fe262c3763', value: addressWord('0xad332860dd3b6f0e63f4f66e9457900917ac78cd') },
        { label: 'assets[24][USDC]', slot: '0xa8f51e9005215b6f523e78ffd086a59bc20bfb5d382d332ad4d4dd415d0203b2', value: addressWord('0xb7c213cbd24967de9838fa014668fddb338f724b') },
        { label: 'assets[5][POL]', slot: '0x62da2547695afda170dea6dbab0d420d7dcc28755db969525db1395a33d69cdf', value: addressWord('0x9ee17486571917837210824b0d4cadfe3b324d12') },
        { label: 'assets[5][USDC]', slot: '0x37e2a160c9cb78450cdf24c09055ed9276eaf22e06e22689f114446b4741e942', value: addressWord('0xa36893ba308b332fdebfa95916d1df3a2e3cf8b3') },
        { label: 'assets[4][BNB]', slot: '0xf86d4f66221d254b6e01b5f5d046c9123dbaaa11ddac1a921199ae87fb849607', value: addressWord('0x13b70564b1ec12876b20fab5d1bb630311312f4f') },
        { label: 'assets[6][AVAX]', slot: '0x9e8fe16547f65bbfa3aa957aba646896498789f56fb94140ccc7be1de261dde6', value: addressWord('0xc9e4f0b6195f389d9d2b639f2878b7674eb9d8cd') },
        { label: 'assets[6][USDC]', slot: '0xce74f1e4927e033feb8c05215cccb826d5bc2f6ea263991ad51da34c1c4dc75c', value: addressWord('0x41abf4b1559ff709ef8150079bcb26db1fffd117') },
        { label: 'assets[2][ETH]', slot: '0xfca27dc9c61fa5048bd825119b4168d3d9e6c81a34f72d793e19eb85ffa240e1', value: addressWord('0xaeafa26e43f46cd83efe89b1e57c858eb5685a24') },
        { label: 'assets[2][USDC]', slot: '0x8fb78f519ae24273324f6ba94f7edecb3923c61208d1c5d73af9d12ba3f98a5e', value: addressWord('0x46bd0ce9b2b455ac4377cd142ecb8b719715197d') },
        // Sui's keys are the UTF-8 coin type with "0x" and the full 64-character address, as the deposit's `token` is.
        { label: 'assets[21][SUI]', slot: '0xa83ac3c0cd15c90759365aa7503b401938ec715cf6ea03cc130e38f91fdb1258', value: addressWord('0x4676b2a551b25c04e235553c1c81019337384673') },
        { label: 'assets[21][USDC]', slot: '0xf50e363011b577ceda3c207ff37a376430b2d940cff425ad233b8726dd01c576', value: addressWord('0x5635369c8a29a081d26c2e9e28012fca548ba0cb') },
        // Solana's keys are 32 bytes: zeros for SOL, the mint for a token (as the deposit's `token` is).
        { label: 'assets[1][SOL]', slot: '0xa854ba23287a95c22b66b66e4f07bb2441b3fd4ecec9d0720a55aaffc00a6db4', value: addressWord('0x0c09e69a4528945de6d16c7e469dea6996fdf636') },
        { label: 'assets[1][USDC]', slot: '0xf09cf92222e24681af7d1eccf1cd610e5eaeed1fd1e26f1b7380d9533e135a7b', value: addressWord('0xc3f020057510ffe10ceb882e1b48238b43d78a5e') },
      ],
    },
    proxy({
      id: 'sodax-message-layer-sonic',
      name: 'Sodax message layer',
      network: 'sonic',
      proxy: MESSAGE_LAYER,
      proxyCodeHash: MESSAGE_LAYER_PROXY_CODE_HASH,
      implementation: '0xe9cda5aa8e0d0e604dee549068735312958ec85f',
      implementationCodeHash: '0xf65fa3a7b5ba1709e12422f80427006ac5011db02710672701056d472b350675',
    }),
    {
      kind: 'evm-storage',
      id: 'sodax-message-validators-sonic',
      name: 'Sodax message validators on Sonic',
      network: 'sonic',
      contract: MESSAGE_LAYER,
      layout:
        'ConnectionV3 (its source verified exact on Sourcify for the Base implementation 0xad7611b8…20bf6; on Sonic each word below equals the getter, eth_call, at the same block): slot 2 `chainId`, slot 3 `validators` (address[]), slot 4 `validatorsThreshold`, slot 5 `perChainValidatorConfig` (mapping(uint256 => {address[] validators; uint8 threshold})). On the hub a message from chain c is checked against perChainValidatorConfig[c] when it has validators, else the global set (`_getValidatorConfig`); the Safe changes them with `updatePerChainValidators` and `updateValidators`.',
      words: [
        { label: 'chainId', slot: '0x2', value: numberWord(146) },
        { label: 'validators length', slot: '0x3', value: numberWord(2) },
        { label: 'validators[0]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85b', value: addressWord(VALIDATOR_A) },
        { label: 'validators[1]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85c', value: addressWord(VALIDATOR_B) },
        { label: 'validatorsThreshold', slot: '0x4', value: numberWord(2) },
        { label: 'perChain[30] validators length', slot: '0x3fb1f8b5b572f385df2ff517fa4200d6781fd017f742a2f073e874e0dca7758b', value: numberWord(3) },
        { label: 'perChain[30] validators[0]', slot: '0x51cdba5555cc1a1f88c65bc93476f35f6118b4f6506fd0b5269c36183f80ba22', value: addressWord(VALIDATOR_A) },
        { label: 'perChain[30] validators[1]', slot: '0x51cdba5555cc1a1f88c65bc93476f35f6118b4f6506fd0b5269c36183f80ba23', value: addressWord(VALIDATOR_B) },
        { label: 'perChain[30] validators[2]', slot: '0x51cdba5555cc1a1f88c65bc93476f35f6118b4f6506fd0b5269c36183f80ba24', value: addressWord(VALIDATOR_C) },
        { label: 'perChain[30] threshold', slot: '0x3fb1f8b5b572f385df2ff517fa4200d6781fd017f742a2f073e874e0dca7758c', value: numberWord(3) },
        { label: 'perChain[27] validators length', slot: '0x2c8eed490e2e8e94ab99e89b6202d0db22c83d972d2b78b681fe35c98d2baa33', value: numberWord(3) },
        { label: 'perChain[27] validators[0]', slot: '0x7da7699b5700cb8e7da207f834ea09b431676d3117256bd6586b7b780ea6cef2', value: addressWord(VALIDATOR_A) },
        { label: 'perChain[27] validators[1]', slot: '0x7da7699b5700cb8e7da207f834ea09b431676d3117256bd6586b7b780ea6cef3', value: addressWord(VALIDATOR_B) },
        { label: 'perChain[27] validators[2]', slot: '0x7da7699b5700cb8e7da207f834ea09b431676d3117256bd6586b7b780ea6cef4', value: addressWord(VALIDATOR_C) },
        { label: 'perChain[27] threshold', slot: '0x2c8eed490e2e8e94ab99e89b6202d0db22c83d972d2b78b681fe35c98d2baa34', value: numberWord(3) },
        { label: 'perChain[23] validators length', slot: '0x1759eeb783be12e6871ee15567296c25cea65699ad38e9965540ba6254a9037f', value: numberWord(3) },
        { label: 'perChain[23] validators[0]', slot: '0xeb0c6e0347a9b0de989eeafcd63fa64279959c7e03a9764586a0a0d1844718cc', value: addressWord(VALIDATOR_A) },
        { label: 'perChain[23] validators[1]', slot: '0xeb0c6e0347a9b0de989eeafcd63fa64279959c7e03a9764586a0a0d1844718cd', value: addressWord(VALIDATOR_B) },
        { label: 'perChain[23] validators[2]', slot: '0xeb0c6e0347a9b0de989eeafcd63fa64279959c7e03a9764586a0a0d1844718ce', value: addressWord(VALIDATOR_C) },
        { label: 'perChain[23] threshold', slot: '0x1759eeb783be12e6871ee15567296c25cea65699ad38e9965540ba6254a90380', value: numberWord(3) },
        { label: 'perChain[24] validators length', slot: '0x5cc25df4297f13907c2e8c8bb7612ac7d899f1e24c7e8664c22a89192ac286a7', value: numberWord(3) },
        { label: 'perChain[24] validators[0]', slot: '0x9fd7c8393554a0617ecf2cf52daa74ef482f2c12505efd54a0594caf37f6535c', value: addressWord(VALIDATOR_A) },
        { label: 'perChain[24] validators[1]', slot: '0x9fd7c8393554a0617ecf2cf52daa74ef482f2c12505efd54a0594caf37f6535d', value: addressWord(VALIDATOR_B) },
        { label: 'perChain[24] validators[2]', slot: '0x9fd7c8393554a0617ecf2cf52daa74ef482f2c12505efd54a0594caf37f6535e', value: addressWord(VALIDATOR_C) },
        { label: 'perChain[24] threshold', slot: '0x5cc25df4297f13907c2e8c8bb7612ac7d899f1e24c7e8664c22a89192ac286a8', value: numberWord(3) },
        { label: 'perChain[5] validators length', slot: '0x458b30c2d72bfd2c6317304a4594ecbafe5f729d3111b65fdc3a33bd48e5432d', value: numberWord(3) },
        { label: 'perChain[5] validators[0]', slot: '0x98e19d0f170da4e9f222a0166630f82d7adee7523ea47ac943253c6ffaeffc7c', value: addressWord(VALIDATOR_A) },
        { label: 'perChain[5] validators[1]', slot: '0x98e19d0f170da4e9f222a0166630f82d7adee7523ea47ac943253c6ffaeffc7d', value: addressWord(VALIDATOR_B) },
        { label: 'perChain[5] validators[2]', slot: '0x98e19d0f170da4e9f222a0166630f82d7adee7523ea47ac943253c6ffaeffc7e', value: addressWord(VALIDATOR_C) },
        { label: 'perChain[5] threshold', slot: '0x458b30c2d72bfd2c6317304a4594ecbafe5f729d3111b65fdc3a33bd48e5432e', value: numberWord(3) },
        { label: 'perChain[4] validators length', slot: '0x3eec716f11ba9e820c81ca75eb978ffb45831ef8b7a53e5e422c26008e1ca6d5', value: numberWord(3) },
        { label: 'perChain[4] validators[0]', slot: '0x38b68c657c30fe30e8944704632a22b96d47016fb6852aa0431846e2d48b194b', value: addressWord(VALIDATOR_A) },
        { label: 'perChain[4] validators[1]', slot: '0x38b68c657c30fe30e8944704632a22b96d47016fb6852aa0431846e2d48b194c', value: addressWord(VALIDATOR_B) },
        { label: 'perChain[4] validators[2]', slot: '0x38b68c657c30fe30e8944704632a22b96d47016fb6852aa0431846e2d48b194d', value: addressWord(VALIDATOR_C) },
        { label: 'perChain[4] threshold', slot: '0x3eec716f11ba9e820c81ca75eb978ffb45831ef8b7a53e5e422c26008e1ca6d6', value: numberWord(3) },
        { label: 'perChain[6] validators length', slot: '0x069400f22b28c6c362558d92f66163cec5671cba50b61abd2eecfcd0eaeac518', value: numberWord(3) },
        { label: 'perChain[6] validators[0]', slot: '0x22ea1c497a558fc2d78587a2c212ee17f13d28509924cd34835777a746d0a8a3', value: addressWord(VALIDATOR_A) },
        { label: 'perChain[6] validators[1]', slot: '0x22ea1c497a558fc2d78587a2c212ee17f13d28509924cd34835777a746d0a8a4', value: addressWord(VALIDATOR_B) },
        { label: 'perChain[6] validators[2]', slot: '0x22ea1c497a558fc2d78587a2c212ee17f13d28509924cd34835777a746d0a8a5', value: addressWord(VALIDATOR_C) },
        { label: 'perChain[6] threshold', slot: '0x069400f22b28c6c362558d92f66163cec5671cba50b61abd2eecfcd0eaeac519', value: numberWord(3) },
        { label: 'perChain[2] validators length', slot: '0x89832631fb3c3307a103ba2c84ab569c64d6182a18893dcd163f0f1c2090733a', value: numberWord(3) },
        { label: 'perChain[2] validators[0]', slot: '0xce69ad09c79cd38934b567412ffa82bf024fcb938a8b7ec112fb038de5047bb2', value: addressWord(VALIDATOR_A) },
        { label: 'perChain[2] validators[1]', slot: '0xce69ad09c79cd38934b567412ffa82bf024fcb938a8b7ec112fb038de5047bb3', value: addressWord(VALIDATOR_B) },
        { label: 'perChain[2] validators[2]', slot: '0xce69ad09c79cd38934b567412ffa82bf024fcb938a8b7ec112fb038de5047bb4', value: addressWord(VALIDATOR_C) },
        { label: 'perChain[2] threshold', slot: '0x89832631fb3c3307a103ba2c84ab569c64d6182a18893dcd163f0f1c2090733b', value: numberWord(3) },
        // Sui (relay 21; piece M5d), read 2026-12-18 at Sonic block 84,264,068 from both providers: the same three, three of three.
        { label: 'perChain[21] validators length', slot: '0xdcae836ed36bf3d20474cfcca00229d5b3b00239a2a956d8ca4bf29e25a7143c', value: numberWord(3) },
        { label: 'perChain[21] validators[0]', slot: '0x2df1867bd6407ab07695ab737b8c36141b335b380b049ab6e98255807ddf68ea', value: addressWord(VALIDATOR_A) },
        { label: 'perChain[21] validators[1]', slot: '0x2df1867bd6407ab07695ab737b8c36141b335b380b049ab6e98255807ddf68eb', value: addressWord(VALIDATOR_B) },
        { label: 'perChain[21] validators[2]', slot: '0x2df1867bd6407ab07695ab737b8c36141b335b380b049ab6e98255807ddf68ec', value: addressWord(VALIDATOR_C) },
        { label: 'perChain[21] threshold', slot: '0xdcae836ed36bf3d20474cfcca00229d5b3b00239a2a956d8ca4bf29e25a7143d', value: numberWord(3) },
        // Solana (relay 1; piece M6c), read 2026-12-18 at Sonic block 84,276,509 from PublicNode and dRPC: the same three, three of three.
        { label: 'perChain[1] validators length', slot: '0x1471eb6eb2c5e789fc3de43f8ce62938c7d1836ec861730447e2ada8fd81017b', value: numberWord(3) },
        { label: 'perChain[1] validators[0]', slot: '0x5ab3c568e6b9e23c87101e15642000038e2a634c0eba9355f868407d119483c2', value: addressWord(VALIDATOR_A) },
        { label: 'perChain[1] validators[1]', slot: '0x5ab3c568e6b9e23c87101e15642000038e2a634c0eba9355f868407d119483c3', value: addressWord(VALIDATOR_B) },
        { label: 'perChain[1] validators[2]', slot: '0x5ab3c568e6b9e23c87101e15642000038e2a634c0eba9355f868407d119483c4', value: addressWord(VALIDATOR_C) },
        { label: 'perChain[1] threshold', slot: '0x1471eb6eb2c5e789fc3de43f8ce62938c7d1836ec861730447e2ada8fd81017c', value: numberWord(3) },
      ],
    },
    proxy({
      id: 'sodax-usdc-vault',
      name: 'Sodax sodaUSDC vault',
      network: 'sonic',
      proxy: '0xabbb91c0617090f0028bdc27597cd0d038f3a833',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0xba5208c1ee558c8e150bf9a0cf6cc4b43cdbbee8',
      implementationCodeHash: '0xcffb91133a26bf7c50a64a0dd68838a864fa8d0417ca6e27e22a8bbf744b3d22',
    }),
    // Which rate-limit contract the sodaUSDC vault calls on every deposit and withdrawal (its `rateLimits()`): the
    // `sodax-vault-rate-limits` record below watches that contract's code and owner, this word that the vault still
    // names it. A note when it differs, as every Sodax record.
    {
      kind: 'evm-storage',
      id: 'sodax-usdc-vault-settings',
      name: 'Sodax sodaUSDC vault settings',
      network: 'sonic',
      contract: '0xabbb91c0617090f0028bdc27597cd0d038f3a833',
      layout:
        'VaultToken as SonicScan shows it (an exact match; the implementation the `sodax-usdc-vault` record pins): OpenZeppelin v5’s ERC20, Ownable2Step, UUPS and Initializable bases keep their state in namespaced slots and FeeM has none, so its own variables start at slot 0: `xTokenManager` 0, `maxDebit` 1, `currentDebit` 2, `tokenInfo` 3, `supportedTokens` 4, `feeRecipient` 5, `rateLimits` 6 (set by `initialize` only; no setter, so only an upgrade can change it). The value is `rateLimits()` as both Sonic providers answered it on 2026-12-21 (packages/core/test/fixtures/sodax-sonic-vault-reads.json and sodax-usdt-vault-reads.json); the slot is from the source and is first read from the chain by the watch itself.',
      words: [{ label: 'rateLimits', slot: '0x6', value: addressWord('0xa1986e8b7fe5657822e593297cfa1a85354911cc') }],
    },
    // The USDT bridge piece (read 2026-12-21 at Sonic block 84,405,578, both providers): the sodaUSDT vault is the sodaUSDC vault's
    // code at another proxy (the same proxy build, implementation, code hash and owner Safe), and both vaults' one
    // rate-limit contract, which any of its admins can pause (stopping both vaults). Then the USDT members' hub assets:
    // Base's runs the Sodax proxies' own build, Arbitrum's the hub assets' usual one; both the hub assets' implementation.
    proxy({
      id: 'sodax-usdt-vault',
      name: 'Sodax sodaUSDT vault',
      network: 'sonic',
      proxy: '0xbdf1f453fcb61424011bbddcb96cfdb30f3fe876',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0xba5208c1ee558c8e150bf9a0cf6cc4b43cdbbee8',
      implementationCodeHash: '0xcffb91133a26bf7c50a64a0dd68838a864fa8d0417ca6e27e22a8bbf744b3d22',
    }),
    // The sodaUSDT vault's own `rateLimits()` word, as the sodaUSDC vault's above (the same implementation, so the same
    // slot 6): that it still names the rate-limit contract below. A note when it differs, as every Sodax record.
    {
      kind: 'evm-storage',
      id: 'sodax-usdt-vault-settings',
      name: 'Sodax sodaUSDT vault settings',
      network: 'sonic',
      contract: '0xbdf1f453fcb61424011bbddcb96cfdb30f3fe876',
      layout:
        'The sodaUSDC vault’s layout (`sodax-usdc-vault-settings`): the same VaultToken implementation, so `rateLimits` is slot 6. The value is `rateLimits()` as both Sonic providers answered it on 2026-12-21 at block 84,405,578 (packages/core/test/fixtures/sodax-usdt-vault-reads.json); the slot is from the source and is first read from the chain by the watch itself.',
      words: [{ label: 'rateLimits', slot: '0x6', value: addressWord('0xa1986e8b7fe5657822e593297cfa1a85354911cc') }],
    },
    proxy({
      id: 'sodax-vault-rate-limits',
      name: 'Sodax vault rate limits (both vaults)',
      network: 'sonic',
      proxy: '0xa1986e8b7fe5657822e593297cfa1a85354911cc',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0xda891dcefab4c8faa85be7e66d952e01d9d6e41a',
      implementationCodeHash: '0xd278361e9db9c7e29eff6bdc1c78a9286298cf4a0dce3d1cab265d1a995e9265',
    }),
    hubAsset({ id: 'sodax-hub-asset-base-usdt', name: 'Sodax hub asset: Base USDT', proxy: '0x23889bd0e8e718d47a72fdd8b82da39ec856240f', proxyCodeHash: ERC1967_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-arbitrum-usdt', name: 'Sodax hub asset: Arbitrum USDT', proxy: '0x3c0a80c6a1110fc80309382b3989ec626c135ee9', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    // The hub manager (added 2026-12-21): it sends the hub's admin messages to the Solana and Sui rate limits, which
    // take them from it alone, so whoever runs it can change or pause their payout limits. A UUPS proxy (the ERC-1967
    // build above; `proxiableUUID` refuses a call through the proxy) whose implementation (8,108 bytes, not on
    // Sourcify) has `sendMessage`, `encodePause`, `upgradeToAndCall`, `transferOwnership` and Ownable2Step's
    // `pendingOwner` and `acceptOwnership`. Its owner is one plain key, so its pending owner is read too: someone set
    // there is a change before they take over. Read 2026-12-21 at block 84,398,367 from Sonic Labs, PublicNode and
    // dRPC, which agreed (the owner also as `owner()`, the pending owner as `pendingOwner()`).
    proxy({
      id: 'sodax-hub-manager',
      name: 'Sodax hub manager',
      network: 'sonic',
      proxy: HUB_MANAGER,
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0xd7021edbc7e6a0cbb343eb0806cc624f492e07b6',
      implementationCodeHash: '0xa5b892cefb6de80563cf053269e9f82db45f58093127d20e1d1d3c8e1bc568a3',
      owner: HUB_ADMIN,
      pendingOwner: ZERO_ADDRESS,
    }),
    {
      // The hub manager's slot 0, pinned as a raw word: it holds the message layer the hub manager sends through (its
      // `connection`, one clean address word; slots 1 to 7 are zero). Its code isn't verified, so no layout is derived
      // and no other slot is named; the owner could re-point it with no upgrade. Read 2026-12-21 at block 84,406,211
      // from Sonic Labs and PublicNode, which agreed (chain 146).
      kind: 'evm-storage',
      id: 'sodax-hub-manager-settings',
      name: 'Sodax hub manager slot 0',
      network: 'sonic',
      contract: HUB_MANAGER,
      layout:
        'Unverified code (not on Sourcify): slot 0 read raw. It holds the message layer the hub manager sends through (`connection()` answers the same address); slots 1 to 7 were zero when read. The record check holds it to the hub asset manager settings’ `connection`.',
      words: [{ label: 'hub manager slot 0 (message layer)', slot: '0x0', value: addressWord(MESSAGE_LAYER) }],
    },
    // The two plain keys on Sonic the Solana and Sui rate limits name: no code at either (read 2026-12-21 at block
    // 84,407,491 from Sonic Labs and PublicNode, which agreed). A contract or delegation appearing there fails.
    { kind: 'evm-key', id: 'sodax-hub-admin-key', name: 'Sodax hubAdmin (the hub manager’s owner)', network: 'sonic', address: HUB_ADMIN, code: 'none' },
    { kind: 'evm-key', id: 'sodax-hub-signers-key', name: 'Sodax hubSigners', network: 'sonic', address: HUB_SIGNERS, code: 'none' },
    hubAsset({ id: 'sodax-hub-asset-base-eth', name: 'Sodax hub asset: Base ETH', proxy: '0x70178089842be7f8e4726b33f0d1569db8021faa', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-base-usdc', name: 'Sodax hub asset: Base USDC', proxy: '0x72e852545b024ddcbc5b70c1bcbdaa025164259c', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-base-eurc', name: 'Sodax hub asset: Base EURC', proxy: '0x228615a4e0cb4cb1a8931605301661db2782adb8', proxyCodeHash: HUB_ASSET_EURC_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-stellar-xlm', name: 'Sodax hub asset: Stellar XLM', proxy: '0x8ac68af223907fb1b893086601a3d99e00f2fa9d', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-stellar-usdc', name: 'Sodax hub asset: Stellar USDC', proxy: '0x348007b53f25a9a857ab8ea81ec9e3ccbcf440f2', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-stellar-eurc', name: 'Sodax hub asset: Stellar EURC', proxy: '0x93d5d2382f302fa78350c18b4df3ee0bd09b3945', proxyCodeHash: HUB_ASSET_EURC_PROXY_CODE_HASH }),
    // Arbitrum's two (read 2026-12-16 UTC, both providers): the same implementation and the other four's proxy build.
    hubAsset({ id: 'sodax-hub-asset-arbitrum-eth', name: 'Sodax hub asset: Arbitrum ETH', proxy: '0xdcd9578b51ef55239b6e68629d822a8d97c95b86', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-arbitrum-usdc', name: 'Sodax hub asset: Arbitrum USDC', proxy: '0xdb7bda65c3a1c51d64dc4444e418684677334109', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    // Piece F4's nine (read 2026-12-16 about 20:40 UTC, both providers): the same implementation; Ethereum's two run the
    // Sodax proxies' own build, the other seven the hub assets' usual one.
    hubAsset({ id: 'sodax-hub-asset-optimism-eth', name: 'Sodax hub asset: Optimism ETH', proxy: '0xad332860dd3b6f0e63f4f66e9457900917ac78cd', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-optimism-usdc', name: 'Sodax hub asset: Optimism USDC', proxy: '0xb7c213cbd24967de9838fa014668fddb338f724b', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-polygon-pol', name: 'Sodax hub asset: Polygon POL', proxy: '0x9ee17486571917837210824b0d4cadfe3b324d12', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-polygon-usdc', name: 'Sodax hub asset: Polygon USDC', proxy: '0xa36893ba308b332fdebfa95916d1df3a2e3cf8b3', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-bnb-bnb', name: 'Sodax hub asset: BNB Chain BNB', proxy: '0x13b70564b1ec12876b20fab5d1bb630311312f4f', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-avalanche-avax', name: 'Sodax hub asset: Avalanche AVAX', proxy: '0xc9e4f0b6195f389d9d2b639f2878b7674eb9d8cd', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-avalanche-usdc', name: 'Sodax hub asset: Avalanche USDC', proxy: '0x41abf4b1559ff709ef8150079bcb26db1fffd117', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-ethereum-eth', name: 'Sodax hub asset: Ethereum ETH', proxy: '0xaeafa26e43f46cd83efe89b1e57c858eb5685a24', proxyCodeHash: ERC1967_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-ethereum-usdc', name: 'Sodax hub asset: Ethereum USDC', proxy: '0x46bd0ce9b2b455ac4377cd142ecb8b719715197d', proxyCodeHash: ERC1967_PROXY_CODE_HASH }),
    // Sui's two (piece M5d; read 2026-12-18 at Sonic block 84,264,068, both providers): the same implementation and the
    // hub assets' usual proxy build.
    hubAsset({ id: 'sodax-hub-asset-sui-sui', name: 'Sodax hub asset: Sui SUI', proxy: '0x4676b2a551b25c04e235553c1c81019337384673', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-sui-usdc', name: 'Sodax hub asset: Sui USDC', proxy: '0x5635369c8a29a081d26c2e9e28012fca548ba0cb', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    // Solana's two (piece M6c; read 2026-12-18 at Sonic block 84,276,509, PublicNode and dRPC): the same implementation
    // and the hub assets' usual proxy build, owned by the hub asset manager.
    hubAsset({ id: 'sodax-hub-asset-solana-sol', name: 'Sodax hub asset: Solana SOL', proxy: '0x0c09e69a4528945de6d16c7e469dea6996fdf636', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-solana-usdc', name: 'Sodax hub asset: Solana USDC', proxy: '0xc3f020057510ffe10ceb882e1b48238b43d78a5e', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    // Its nonce read 2026-12-16T19:58Z at Sonic block 84,201,745, both providers agreeing (D1140).
    safe('sonic', { nonce: 449 }),
    proxy({
      id: 'sodax-asset-manager-base',
      name: 'Sodax Asset Manager',
      network: 'base',
      proxy: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0x79f9b344bb64af1e89b0c3d20ded4f299f4ff262',
      implementationCodeHash: '0x08ff69160088f9042b1e7b9b8719a9998d3692b2ebc6a3aed4d63b242d289986',
    }),
    proxy({
      id: 'sodax-message-layer-base',
      name: 'Sodax message layer',
      network: 'base',
      proxy: MESSAGE_LAYER,
      proxyCodeHash: MESSAGE_LAYER_PROXY_CODE_HASH,
      implementation: '0xad7611b88616a301697b0dc551bbfb3625520bf6',
      implementationCodeHash: '0x28613918103c9a3a096489a8198cd39de3faba449faa93d25e2f03d72ab88f07',
    }),
    {
      kind: 'evm-storage',
      id: 'sodax-message-validators-base',
      name: 'Sodax message validators on Base',
      network: 'base',
      contract: MESSAGE_LAYER,
      layout:
        'ConnectionV3 as verified exact on Sourcify for this implementation: slot 2 `chainId`, slot 3 `validators` (address[]), slot 4 `validatorsThreshold`; off the hub every message, the hub’s deliveries included, is checked against this global set (`_getValidatorConfig`). Each word equals the getter (`listValidators()`, `getValidatorThreshold()`, eth_call) at the block read.',
      words: [
        { label: 'chainId', slot: '0x2', value: numberWord(30) },
        { label: 'validators length', slot: '0x3', value: numberWord(2) },
        { label: 'validators[0]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85b', value: addressWord(VALIDATOR_A) },
        { label: 'validators[1]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85c', value: addressWord(VALIDATOR_B) },
        { label: 'validatorsThreshold', slot: '0x4', value: numberWord(2) },
      ],
    },
    // Its nonce read 2026-12-16T19:58Z at Base block 71,303,780, both providers agreeing (D1140).
    safe('base', { nonce: 22 }),
    // Its settings and rate limit read 2026-12-16 at about 21:52Z (block 71,337,689), both providers agreeing; the rate
    // limit's implementation is 11,929 bytes.
    spokeSettings('base', { assetManager: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3', connection: MESSAGE_LAYER, rateLimit: '0x674a76be36ee36f201df3f918fe0d30ac969ffab' }),
    rateLimit('base', { proxy: '0x674a76be36ee36f201df3f918fe0d30ac969ffab', implementation: '0xed6a8c0bdbd99c7c902be9837cca9ced6cbbeddd', implementationCodeHash: '0xaaafcad56a58749d9956d3fbbf6aa92c12ae5df838b05bf24f9c96c676cfd738' }),
    {
      kind: 'stellar-contract',
      id: 'sodax-asset-manager-stellar',
      name: 'Sodax Asset Manager',
      network: 'stellar',
      contract: 'CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3',
      wasmHash: '4e75c12b83723e8109e0e0b3dc117d9571d241dbbab39f1161565dd8bdc025d9',
      admin: 'GDNTVBAY3SDT4G5WKUFXASZJROUVPPDJQOH4A6C6DSLGTSZ7LJ6AHGBJ',
      adminAccount: {
        masterWeight: 0,
        low: 2,
        medium: 2,
        high: 2,
        signers: [
          { signer: 'GBQEI4D3E2XTO74TR25QYLR4I7QDZGSXWSANT5KIUYN5KFJFF27KORQL', weight: 1 },
          { signer: 'GBRGT64WXMTTSSLAHKEIOX2JNZ5W2C5V5NZHEL7VEOEGQVRYAI7MZYZP', weight: 1 },
          { signer: 'GCF3DZX3OWDWATBIAGHTFRAJPQUJCLETOMKYY25UFO2KDJMGQO7IWI2A', weight: 1 },
        ],
      },
      // The rest of its instance storage, read 2026-12-16 at about 20:05Z at ledger 66,032,078, both providers agreeing:
      // the message layer (Stellar's ConnectionV3, CDFQ…OPEP), the relayer that delivers to it, the hub asset manager
      // on Sonic (its 20 bytes) and Sonic's chain id, the rate limit contract. The code at Connection and RateLimit is
      // not watched (docs/operations.md "Sodax upgrade watch", "Not watched").
      settings: {
        Connection: 'address CDFQDDPUPAM3XPGORHDOEFRNLMKOH3N3X6XTXNLSXJQXIU3RVCM3OPEP',
        Executor: 'address GCHCDD5UHZHYWQIQR7RVXWUYFGUNXEUPCM4Q6RVGKOWWQG3FSYGJ7OHA',
        HubAssetManager: `bytes ${HUB_ASSET_MANAGER}`,
        HubChainId: 'u128 146',
        RateLimit: 'address CD7Q7M4Z4QWVTSJV6ELRFIBKTOLIW5KNCAL7R7T3W5PQ36MDPPN7DV3R',
      },
      // The instance last written at ledger 64,329,098, read 2026-12-16T19:58Z at ledger 66,031,965, both providers
      // agreeing (D1140). No digit separators: a notice quotes this line as it is.
      lastModified: 64329098,
    },
    // Arbitrum (read 2026-12-16 UTC, both providers agreeing; the check's run at block 533,941,660 below). The asset manager is Base's address,
    // proxy build and owner Safe; its implementation is its own address with 10,110 bytes of code that differ from
    // Base's reviewed implementation only where the code holds its own address.
    proxy({
      id: 'sodax-asset-manager-arbitrum',
      name: 'Sodax Asset Manager',
      network: 'arbitrum',
      proxy: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0x6bc8c37cba91f76e68c9e6d689a9c21e4d32079b',
      implementationCodeHash: '0x9ff7ce410777a006991e4c103d2013c1b33447548639e02684b53035e7bdc185',
    }),
    // The message layer the asset manager names (`connection()`): the same proxy address and build as on Sonic and Base,
    // behind its own implementation: 15,145 bytes, Base's verified implementation byte for byte but for the three places
    // the code holds its own address (compared 2026-12-16 UTC; Sourcify has no entry for this address itself).
    proxy({
      id: 'sodax-message-layer-arbitrum',
      name: 'Sodax message layer',
      network: 'arbitrum',
      proxy: MESSAGE_LAYER,
      proxyCodeHash: MESSAGE_LAYER_PROXY_CODE_HASH,
      implementation: '0x53ea44d62a266a122ed5cfa7ea8b9dc170818165',
      implementationCodeHash: '0xa464ce358fb4b243c4c572772ce233aed9abe32701a95a000eae239ebc45453f',
    }),
    {
      kind: 'evm-storage',
      id: 'sodax-message-validators-arbitrum',
      name: 'Sodax message validators on Arbitrum',
      network: 'arbitrum',
      contract: MESSAGE_LAYER,
      layout:
        'ConnectionV3’s layout as on Base (slot 2 `chainId`, slot 3 `validators` (address[]), slot 4 `validatorsThreshold`). This implementation’s code is Base’s verified one but for its own address (Sourcify has no entry for the address itself), and the layout rests on the reads too: on 2026-12-16 each word equalled the getter (`listValidators()`, `getValidatorThreshold()`, eth_call) at the block read on both providers, and slot 2 holds 23, Arbitrum’s relay id.',
      words: [
        { label: 'chainId', slot: '0x2', value: numberWord(23) },
        { label: 'validators length', slot: '0x3', value: numberWord(2) },
        { label: 'validators[0]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85b', value: addressWord(VALIDATOR_A) },
        { label: 'validators[1]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85c', value: addressWord(VALIDATOR_B) },
        { label: 'validatorsThreshold', slot: '0x4', value: numberWord(2) },
      ],
    },
    // Its nonce read 2026-12-16T19:58Z at Arbitrum block 533,940,518, again 21:18Z at 533,958,157 (`nonce()` and slot
    // 5) and again 21:23Z at 533,959,115, both providers agreeing (D1140).
    safe('arbitrum', { nonce: 24 }),
    // Its settings and rate limit read 2026-12-16 at about 21:52Z (block 533,965,080), both providers agreeing; the rate
    // limit's implementation is 11,929 bytes.
    spokeSettings('arbitrum', { assetManager: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3', connection: MESSAGE_LAYER, rateLimit: '0x3919f86cb8de6c5b9d8c6b2be6361d6b9029038c' }),
    rateLimit('arbitrum', { proxy: '0x3919f86cb8de6c5b9d8c6b2be6361d6b9029038c', implementation: '0xecef079897b633b04c5e9a290e1c567d399a8a4b', implementationCodeHash: '0x90577c804802ecf5b7751adf777d5300296098c06d4393115313c2071ec56e01' }),
    // Optimism (read 2026-12-16 about 20:40 UTC at block 160,927,435, both providers agreeing). Base's asset manager
    // address, proxy build and owner Safe; its implementation's 10,110 bytes differ from Base's reviewed implementation
    // only where the code holds its own address.
    proxy({
      id: 'sodax-asset-manager-optimism',
      name: 'Sodax Asset Manager',
      network: 'optimism',
      proxy: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0x30e603f6f4a0642579a9eb87f39e97c3d63c5185',
      implementationCodeHash: '0x345343cd6acfb3fab2c0e91c93b87d2209406b1e93985820e41d7047b49e100e',
    }),
    // Its message layer (`connection()`): 15,145 bytes of implementation, Base's verified one byte for byte but for the
    // three places the code holds its own address.
    proxy({
      id: 'sodax-message-layer-optimism',
      name: 'Sodax message layer',
      network: 'optimism',
      proxy: MESSAGE_LAYER,
      proxyCodeHash: MESSAGE_LAYER_PROXY_CODE_HASH,
      implementation: '0xb2295a165efb109a4527664587746989328971c5',
      implementationCodeHash: '0x697f8ca33d2019684e22922a689d652361f9423bd42cfd98bef07be2c72e6d54',
    }),
    {
      kind: 'evm-storage',
      id: 'sodax-message-validators-optimism',
      name: 'Sodax message validators on Optimism',
      network: 'optimism',
      contract: MESSAGE_LAYER,
      layout:
        'ConnectionV3’s layout as on Base (slot 2 `chainId`, slot 3 `validators` (address[]), slot 4 `validatorsThreshold`). This implementation’s code is Base’s verified one but for its own address, and the layout rests on the reads too: on 2026-12-16 each word equalled the getter (`listValidators()`, `getValidatorThreshold()`, eth_call) at the block read on both providers, and slot 2 holds 24, Optimism’s relay id.',
      words: [
        { label: 'chainId', slot: '0x2', value: numberWord(24) },
        { label: 'validators length', slot: '0x3', value: numberWord(2) },
        { label: 'validators[0]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85b', value: addressWord(VALIDATOR_A) },
        { label: 'validators[1]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85c', value: addressWord(VALIDATOR_B) },
        { label: 'validatorsThreshold', slot: '0x4', value: numberWord(2) },
      ],
    },
    // Its nonce read 22 on both providers (slot 5 and nonce(), block 160,927,435), 2026-12-16 UTC, and again at 21:23Z
    // (block 160,928,719), both agreeing (D1140).
    safe('optimism', { nonce: 22 }),
    // Its settings and rate limit read 2026-12-16 at about 21:52Z (block 160,929,576), both providers agreeing; the rate
    // limit's implementation is 11,929 bytes.
    // The same rate-limit proxy, implementation and code as Arbitrum's (one deployment address on both).
    spokeSettings('optimism', { assetManager: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3', connection: MESSAGE_LAYER, rateLimit: '0x3919f86cb8de6c5b9d8c6b2be6361d6b9029038c' }),
    rateLimit('optimism', { proxy: '0x3919f86cb8de6c5b9d8c6b2be6361d6b9029038c', implementation: '0xecef079897b633b04c5e9a290e1c567d399a8a4b', implementationCodeHash: '0x90577c804802ecf5b7751adf777d5300296098c06d4393115313c2071ec56e01' }),
    // Polygon (read 2026-12-16 about 20:40 UTC at block 99,165,433, both providers agreeing). Base's asset manager
    // address, proxy build and owner Safe; its implementation's 10,110 bytes differ from Base's reviewed implementation
    // only where the code holds its own address.
    proxy({
      id: 'sodax-asset-manager-polygon',
      name: 'Sodax Asset Manager',
      network: 'polygon',
      proxy: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0xb5239140745067502ee35b4e2dc2869418db8309',
      implementationCodeHash: '0x0186e6497693c4814b8b11c4aa7e6eaa733e1a9d1bf71c8fc2c8f24cee547fcd',
    }),
    // Its message layer (`connection()`): 15,145 bytes of implementation, Base's verified one byte for byte but for the
    // three places the code holds its own address.
    proxy({
      id: 'sodax-message-layer-polygon',
      name: 'Sodax message layer',
      network: 'polygon',
      proxy: MESSAGE_LAYER,
      proxyCodeHash: MESSAGE_LAYER_PROXY_CODE_HASH,
      implementation: '0x8224b8d5423fe67e847dadd343f0702231ab6a3d',
      implementationCodeHash: '0x56457bcd2a068fa599530f4d0d438eb14e55fff742bae6653617bf75ae143d06',
    }),
    {
      kind: 'evm-storage',
      id: 'sodax-message-validators-polygon',
      name: 'Sodax message validators on Polygon',
      network: 'polygon',
      contract: MESSAGE_LAYER,
      layout:
        'ConnectionV3’s layout as on Base (slot 2 `chainId`, slot 3 `validators` (address[]), slot 4 `validatorsThreshold`). This implementation’s code is Base’s verified one but for its own address, and the layout rests on the reads too: on 2026-12-16 each word equalled the getter (`listValidators()`, `getValidatorThreshold()`, eth_call) at the block read on both providers, and slot 2 holds 5, Polygon’s relay id.',
      words: [
        { label: 'chainId', slot: '0x2', value: numberWord(5) },
        { label: 'validators length', slot: '0x3', value: numberWord(2) },
        { label: 'validators[0]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85b', value: addressWord(VALIDATOR_A) },
        { label: 'validators[1]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85c', value: addressWord(VALIDATOR_B) },
        { label: 'validatorsThreshold', slot: '0x4', value: numberWord(2) },
      ],
    },
    // Its nonce read 23 on both providers (slot 5 and nonce(), block 99,165,433), 2026-12-16 UTC, and again at 21:23Z
    // (block 99,167,130), both agreeing (D1140).
    safe('polygon', { nonce: 23 }),
    // Its settings and rate limit read 2026-12-16 at about 21:52Z (block 99,168,279), both providers agreeing; the rate
    // limit's implementation is 11,929 bytes.
    spokeSettings('polygon', { assetManager: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3', connection: MESSAGE_LAYER, rateLimit: '0x6958a4cbfe11406e2a1c1d3a71a1971ad8b3b92f' }),
    rateLimit('polygon', { proxy: '0x6958a4cbfe11406e2a1c1d3a71a1971ad8b3b92f', implementation: '0x390ceed555905ec225da330a188ea04e85570f00', implementationCodeHash: '0xd2e5de428816d71c81a76ca8b5189fc8f99bfa715eebad80e067f889b984d0b3' }),
    // BNB Chain (read 2026-12-16 about 20:40 UTC at block 139,747,034, both providers agreeing). Base's asset manager
    // address, proxy build and owner Safe; its implementation is Base's reviewed one itself (the same address and
    // code).
    proxy({
      id: 'sodax-asset-manager-bnb',
      name: 'Sodax Asset Manager',
      network: 'bnb',
      proxy: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0x79f9b344bb64af1e89b0c3d20ded4f299f4ff262',
      implementationCodeHash: '0x08ff69160088f9042b1e7b9b8719a9998d3692b2ebc6a3aed4d63b242d289986',
    }),
    // Its message layer (`connection()`), at its own address, the same proxy build: 15,145 bytes of implementation,
    // Base's verified one byte for byte but for the three places the code holds its own address.
    proxy({
      id: 'sodax-message-layer-bnb',
      name: 'Sodax message layer',
      network: 'bnb',
      proxy: BNB_MESSAGE_LAYER,
      proxyCodeHash: MESSAGE_LAYER_PROXY_CODE_HASH,
      implementation: '0x1ae3583d268ee3fe273fa7c815d7b3fb9cf136db',
      implementationCodeHash: '0x996b6f58b7a5401aa12069cab9ee8f6129987b4f6873ef08e29d926eacaa8629',
    }),
    {
      kind: 'evm-storage',
      id: 'sodax-message-validators-bnb',
      name: 'Sodax message validators on BNB Chain',
      network: 'bnb',
      contract: BNB_MESSAGE_LAYER,
      layout:
        'ConnectionV3’s layout as on Base (slot 2 `chainId`, slot 3 `validators` (address[]), slot 4 `validatorsThreshold`). This implementation’s code is Base’s verified one but for its own address, and the layout rests on the reads too: on 2026-12-16 each word equalled the getter (`listValidators()`, `getValidatorThreshold()`, eth_call) at the block read on both providers, and slot 2 holds 4, BNB Chain’s relay id.',
      words: [
        { label: 'chainId', slot: '0x2', value: numberWord(4) },
        { label: 'validators length', slot: '0x3', value: numberWord(2) },
        { label: 'validators[0]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85b', value: addressWord(VALIDATOR_A) },
        { label: 'validators[1]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85c', value: addressWord(VALIDATOR_B) },
        { label: 'validatorsThreshold', slot: '0x4', value: numberWord(2) },
      ],
    },
    // Its nonce read 19 on both providers (slot 5 and nonce(), block 139,747,034), 2026-12-16 UTC, and again at 21:23Z
    // (block 139,752,655), both agreeing (D1140).
    safe('bnb', { nonce: 19 }),
    // Its settings and rate limit read 2026-12-16 at about 21:52Z (block 139,756,495), both providers agreeing; the rate
    // limit's implementation is 11,929 bytes.
    // Its connection is BNB Chain's own message layer (the network record's messageLayer), as the shape check holds.
    spokeSettings('bnb', { assetManager: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3', connection: BNB_MESSAGE_LAYER, rateLimit: '0x36134a03dcd03bbe858b8f7ed28a71aac608f9e7' }),
    rateLimit('bnb', { proxy: '0x36134a03dcd03bbe858b8f7ed28a71aac608f9e7', implementation: '0x0a157465b73a194f02740013932269505f58c319', implementationCodeHash: '0x39ef1c28dbf75c4ad0b3e4b95d41a2dd8dfa4b8b685d8d32f827996f639f59b4' }),
    // Avalanche (read 2026-12-16 about 20:40 UTC at block 103,304,276, both providers agreeing). Its own asset manager
    // address, the same proxy build and owner Safe; its implementation's 10,110 bytes differ from Base's reviewed
    // implementation only where the code holds its own address.
    proxy({
      id: 'sodax-asset-manager-avalanche',
      name: 'Sodax Asset Manager',
      network: 'avalanche',
      proxy: '0x5bdd1e1c5173f4c912cc919742fb94a55ecfaf86',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0xcedf2fb4e6f80a6ff4a979b22b3390b7aec44a73',
      implementationCodeHash: '0x0ec0aace37eebf545ed847d3d693ead32df18e5e84a5fa6c40f936cf43a929db',
    }),
    // Its message layer (`connection()`): 15,145 bytes of implementation, Base's verified one byte for byte but for the
    // three places the code holds its own address.
    proxy({
      id: 'sodax-message-layer-avalanche',
      name: 'Sodax message layer',
      network: 'avalanche',
      proxy: MESSAGE_LAYER,
      proxyCodeHash: MESSAGE_LAYER_PROXY_CODE_HASH,
      implementation: '0x5aa84590ffe6fe0f6b60eb03407d574951845b74',
      implementationCodeHash: '0x4d7e8d6950d4904ceb8515cfbfd6eab36938333d9d4e924a1335d0d14aa0c87b',
    }),
    {
      kind: 'evm-storage',
      id: 'sodax-message-validators-avalanche',
      name: 'Sodax message validators on Avalanche',
      network: 'avalanche',
      contract: MESSAGE_LAYER,
      layout:
        'ConnectionV3’s layout as on Base (slot 2 `chainId`, slot 3 `validators` (address[]), slot 4 `validatorsThreshold`). This implementation’s code is Base’s verified one but for its own address, and the layout rests on the reads too: on 2026-12-16 each word equalled the getter (`listValidators()`, `getValidatorThreshold()`, eth_call) at the block read on both providers, and slot 2 holds 6, Avalanche’s relay id.',
      words: [
        { label: 'chainId', slot: '0x2', value: numberWord(6) },
        { label: 'validators length', slot: '0x3', value: numberWord(2) },
        { label: 'validators[0]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85b', value: addressWord(VALIDATOR_A) },
        { label: 'validators[1]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85c', value: addressWord(VALIDATOR_B) },
        { label: 'validatorsThreshold', slot: '0x4', value: numberWord(2) },
      ],
    },
    // Its nonce read 23 on both providers (slot 5 and nonce(), block 103,304,276), 2026-12-16 UTC, and again at 21:23Z
    // (block 103,306,707), both agreeing (D1140).
    safe('avalanche', { nonce: 23 }),
    // Its settings and rate limit read 2026-12-16 at about 21:52Z (block 103,308,431), both providers agreeing; the rate
    // limit's implementation is 11,929 bytes.
    spokeSettings('avalanche', { assetManager: '0x5bdd1e1c5173f4c912cc919742fb94a55ecfaf86', connection: MESSAGE_LAYER, rateLimit: '0xc3f44f5cbce27e19f02e66d0584b24767bc6c8be' }),
    rateLimit('avalanche', { proxy: '0xc3f44f5cbce27e19f02e66d0584b24767bc6c8be', implementation: '0xf87299a271954ef6941f06b210c38b7d9e501422', implementationCodeHash: '0xf48533b17582eb44c6864709e412cd279206e1b035bc125072cec85c9a4a0a43' }),
    // Ethereum (read 2026-12-16 about 20:40 UTC at block 26,645,346, both providers agreeing). Its own asset manager
    // address and proxy build (163 bytes), the same owner Safe. Its implementation is another build: 10,538 bytes,
    // verified on Sourcify (a match: the code, not its metadata hash; solc 0.8.28, evmVersion prague). Its source
    // differs from Base's (verified there too, an exact match) only in the delivery on Ethereum (`recvMessage`,
    // `nonReentrant`; when the delivery carries data and the recipient has code, it calls the recipient's `hook(token,
    // amount, data)` after paying it) and in `initialize`. `transfer`, the deposit the entries read, is the same source
    // (compared 2026-12-17).
    proxy({
      id: 'sodax-asset-manager-ethereum',
      name: 'Sodax Asset Manager',
      network: 'ethereum',
      proxy: '0x39e77f86c1b1f3fbab362a82b49d2e86c09659b4',
      proxyCodeHash: ETHEREUM_AM_PROXY_CODE_HASH,
      implementation: '0x8a5276fc345bba81c8063911e307e069879cb17e',
      implementationCodeHash: '0x35a2d4b5843c2280bb20da5fd6215dece01d69f427767da4bf983b73c02986c2',
    }),
    // Its message layer (`connection()`) (the hub's address, its proxy another 212-byte build; the implementation
    // Avalanche's very address): 15,145 bytes of implementation, Base's verified one byte for byte but for the three
    // places the code holds its own address.
    proxy({
      id: 'sodax-message-layer-ethereum',
      name: 'Sodax message layer',
      network: 'ethereum',
      proxy: MESSAGE_LAYER,
      proxyCodeHash: ETHEREUM_MESSAGE_LAYER_PROXY_CODE_HASH,
      implementation: '0x5aa84590ffe6fe0f6b60eb03407d574951845b74',
      implementationCodeHash: '0x4d7e8d6950d4904ceb8515cfbfd6eab36938333d9d4e924a1335d0d14aa0c87b',
    }),
    {
      kind: 'evm-storage',
      id: 'sodax-message-validators-ethereum',
      name: 'Sodax message validators on Ethereum',
      network: 'ethereum',
      contract: MESSAGE_LAYER,
      layout:
        'ConnectionV3’s layout as on Base (slot 2 `chainId`, slot 3 `validators` (address[]), slot 4 `validatorsThreshold`). This implementation’s code is Base’s verified one but for its own address, and the layout rests on the reads too: on 2026-12-16 each word equalled the getter (`listValidators()`, `getValidatorThreshold()`, eth_call) at the block read on both providers, and slot 2 holds 2, Ethereum’s relay id.',
      words: [
        { label: 'chainId', slot: '0x2', value: numberWord(2) },
        { label: 'validators length', slot: '0x3', value: numberWord(2) },
        { label: 'validators[0]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85b', value: addressWord(VALIDATOR_A) },
        { label: 'validators[1]', slot: '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85c', value: addressWord(VALIDATOR_B) },
        { label: 'validatorsThreshold', slot: '0x4', value: numberWord(2) },
      ],
    },
    // Its nonce read 20 on both providers (slot 5 and nonce(), block 26,645,346), 2026-12-16 UTC, and again at 21:23Z
    // (block 26,645,553), both agreeing (D1140). It runs Safe v1.4.1's L1 singleton.
    safe('ethereum', { nonce: 20, singleton: SAFE_L1_141 }),
    // Its settings and rate limit read 2026-12-16 at about 21:52Z (block 26,645,698), both providers agreeing; the rate
    // limit's implementation is 11,929 bytes.
    // Its proxy runs the same proxy build as Ethereum's asset manager.
    spokeSettings('ethereum', { assetManager: '0x39e77f86c1b1f3fbab362a82b49d2e86c09659b4', connection: MESSAGE_LAYER, rateLimit: '0xb25508092cf56eaf32c6919a05d07016dac40a70' }),
    rateLimit('ethereum', { proxy: '0xb25508092cf56eaf32c6919a05d07016dac40a70', implementation: '0xc3f44f5cbce27e19f02e66d0584b24767bc6c8be', implementationCodeHash: '0xd33153233990ee4425535d85386ac67cb5f32e95b1814034ca2a7a4be954fa8c', proxyCodeHash: ETHEREUM_AM_PROXY_CODE_HASH }),
    // Sui (piece M5c), read 2026-12-18 from both providers, agreeing (scripts/test/fixtures/sui-programs.json). The
    // package, Config and State ids are core's Sui row (packages/core/src/sodax-networks.ts); the caps were found from
    // the package's publish transaction and the multisig's owned objects (StateService/ListOwnedObjects, read-only). The
    // package is immutable; what can change is a new version (the UpgradeCap), the Config that names the package the
    // SDK calls and the hub it sends to, the connection's State (who signs deliveries), the rate limits' state, and the
    // caps' owners, the one executor and the SUI and USDC rate limits (dynamic fields, their ids derived offline),
    // every dynamic field of the three shared objects (listed whole on each run), and the UpgradeCaps of the linked
    // packages. Not watched yet: the hub's words for relay id 21 on Sonic (required
    // once a Sui entry exists: recordNetworkProblems) (docs/operations.md "Sodax upgrade watch", "Not watched on Sui").
    {
      kind: 'sui-multisig',
      id: 'sodax-sui-admin',
      name: 'Sodax Sui admin (multisig)',
      network: 'sui',
      address: SODAX_SUI_MULTISIG,
      // From the multisig's signature on its update_package transaction (2JfTFmWH…GyQ5), in the committee's order. The
      // fourth key is 'maven' and zero bytes, not a valid Ed25519 point: in effect 2 of 3.
      threshold: 2,
      members: [
        { scheme: 0, signer: 'XYPdi6uQqk0izr/4XgVC60QZEfoUX1VlC8whBEK/hpY=', weight: 1 },
        { scheme: 0, signer: 'Ne9ZtsLclNCcSzXbkLQYuxmpD9CzHEdWpAXH7U6rreI=', weight: 1 },
        { scheme: 0, signer: 'ypCAsQiked75CJ9ZvQkQkQ2hKmRkD0q6+jdD+YhvRC4=', weight: 1 },
        { scheme: 0, signer: 'bWF2ZW4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', weight: 1 },
      ],
    },
    {
      kind: 'sui-package',
      id: 'sodax-sui-asset-manager-package',
      name: 'Sodax Sui asset manager package (version 11)',
      network: 'sui',
      package: SUI_AM_PACKAGE,
      version: '11',
      digest: 'HE7htGWDp4aauHykAMouFJRqmt1tMMjyXRLT91sntqSr',
      modules: { asset_manager: '1169a3d46f2abba71aec4c1f64652ed102e64aa865de721a95d7102a21100f0e', transfer_msg: 'ef8cc7fa8da7b2b28c4a610fc2c31d6890744b6439fd36007cdf51e08a11b77e' },
      linkage: [
        { original: '0x0000000000000000000000000000000000000000000000000000000000000001', upgraded: '0x0000000000000000000000000000000000000000000000000000000000000001', version: '26' },
        { original: '0x0000000000000000000000000000000000000000000000000000000000000002', upgraded: '0x0000000000000000000000000000000000000000000000000000000000000002', version: '62' },
        { original: SUI_RATE_LIMITS_ORIGINAL, upgraded: '0x7892534fced83e7445833e7d3e0ae8cb3eb8483e43903b293f3287ca079622f5', version: '2' },
        { original: '0x5a6ab91581604273c78ef5bf421f0f57868ac40e519d39e2b80f39e9ddaef12e', upgraded: '0xae195d2f41acbd290738d306a6ff360d1a86e0c10544b6377e1988889b50caa4', version: '2' },
        { original: SUI_CONNECTION_ORIGINAL, upgraded: '0x7fee13697e16c35acadce9b395e762aad015de8e817bac947638c33cbbaad64a', version: '2' },
      ],
    },
    {
      kind: 'sui-upgrade-cap',
      id: 'sodax-sui-asset-manager-upgrade-cap',
      name: 'Sodax Sui asset manager UpgradeCap',
      network: 'sui',
      cap: '0x10e080c7e255496be1fe37cef2d12d77b2db0cd175fd2b562d79f60e0824bfc2',
      owner: SODAX_SUI_MULTISIG,
      package: SUI_AM_PACKAGE,
      version: '11',
      policy: '0',
      objectVersion: 1144922992,
    },
    {
      kind: 'sui-object',
      id: 'sodax-sui-asset-manager-config',
      name: 'Sodax Sui asset manager Config',
      network: 'sui',
      object: SUI_CONFIG,
      type: `${SUI_AM_ORIGINAL}::asset_manager::Config`,
      owner: { kind: 'shared', initialSharedVersion: '515353333' },
      // `hub_asset_manager` is the hub asset manager's 20 bytes in base64 (0x60c5681b…37c0). `token_deposits` is a
      // table of the token types ever deposited: anyone's first deposit of a new token moves its size, not its id.
      fields: {
        hub_asset_manager: 'YMVoG9HbTlBzXEyjOGAFpLpJN8A=',
        hub_nid: '146',
        id: SUI_CONFIG,
        latest_package_id: SUI_AM_PACKAGE.slice(2),
        owner: '0xfa6aa7759462fa267b6222ca2f0b8a3d7cf26331b9a5187a261f8645552ef962',
        publisher: { id: '0x7ab1599f9adf2204d33f4139a4f304f75d25b811c2cca26da3e5312870e9cd92', module_name: 'asset_manager', package: 'a17a409164d1676db71b411ab50813ba2c7dd547d2df538c699049566f1ff922' },
        rate_limit_state_id: SUI_RATE_LIMITS_STATE,
        token_deposits: { id: '0x06e2c015921e4afaca972835fb23513ab3e9eb602361ca383b5effb62f895e14' },
        version: '7',
      },
      moving: ['token_deposits.size'],
      objectVersion: 1150033502,
      watch: false,
      // Its one dynamic field: the executor (recorded on its own below, with its value).
      dynamicFields: [{ kind: 'field', fieldId: '0x354c79946364c263db9632b9a3076d648d47fe5c60a73e9c3f573991c79b7205', nameType: `${SUI_AM_V9}::asset_manager::ExecutorKey`, name: SUI_EXECUTOR.slice(2), valueType: 'bool' }],
    },
    {
      // The one executor (a dynamic field `ExecutorKey { executor } -> bool` on the Config, set with the AdminCap):
      // who may relay deliveries to Sui. Its id is derived offline from the key; a new executor is a new field, which
      // the Config's listing (`dynamicFields`, above) fails on, and a move of the asset manager's AdminCap fails the
      // check too (`moveFails`, below).
      kind: 'sui-object',
      id: 'sodax-sui-asset-manager-executor',
      name: 'Sodax Sui asset manager executor',
      network: 'sui',
      object: '0x354c79946364c263db9632b9a3076d648d47fe5c60a73e9c3f573991c79b7205',
      type: `0x0000000000000000000000000000000000000000000000000000000000000002::dynamic_field::Field<${SUI_AM_V9}::asset_manager::ExecutorKey,bool>`,
      owner: { kind: 'object', address: SUI_CONFIG },
      fields: { id: '0x354c79946364c263db9632b9a3076d648d47fe5c60a73e9c3f573991c79b7205', name: { executor: SUI_EXECUTOR }, value: true },
      moving: [],
      objectVersion: 998336873,
      watch: false,
      dynamicField: { parent: SUI_CONFIG, keyType: `${SUI_AM_V9}::asset_manager::ExecutorKey`, key: SUI_EXECUTOR.slice(2) },
    },
    {
      kind: 'sui-object',
      id: 'sodax-sui-connection-state',
      name: 'Sodax Sui connection State',
      network: 'sui',
      object: '0x3ee76d13909ac58ae13baab4c9be5a5142818d9a387aed641825e5d4356969bf',
      type: `${SUI_CONNECTION_ORIGINAL}::connectionv3::State`,
      owner: { kind: 'shared', initialSharedVersion: '515353329' },
      // The validators who sign deliveries to Sui (65-byte uncompressed keys, base64) and how many must sign; the
      // receipts table's id (its size moves with every delivery).
      fields: {
        chain_id: '21',
        id: '0x3ee76d13909ac58ae13baab4c9be5a5142818d9a387aed641825e5d4356969bf',
        receipts: { id: '0x8c4f9d96004ab185c2121be3623e379c864a6ba784b29c2f57f9d67df9776ffc' },
        validators: ['BJ9K9ABRjD2XAQDdC+y0whFOw18m532RVZsEmdzW5KVAMUVDsLumaVLqrqbVZzXE+IXcsCYlnSxyZuOTmAPju1Q=', 'BDV5oj/D3kjMMgtZD2BS9qNfHmiq5sR2DF079LMHVmMYudW3VF9xj5oqrvR3EJSIYFf3KNiaMvsjCEigtLm9Q1U='],
        validators_threshold: '2',
      },
      moving: ['conn_sn', 'receipts.size'],
      objectVersion: 1150033502,
      watch: false,
      dynamicFields: [],
    },
    {
      kind: 'sui-object',
      id: 'sodax-sui-rate-limits-state',
      name: 'Sodax Sui rate limits state',
      network: 'sui',
      object: SUI_RATE_LIMITS_STATE,
      type: `${SUI_RATE_LIMITS_ORIGINAL}::rate_limits::Config`,
      owner: { kind: 'shared', initialSharedVersion: '626937110' },
      // Who on the hub may change the limits (`hub_admin`, `hub_manager`, `hub_signers`: 20-byte addresses in base64),
      // whether it is paused, and the per-token limit table: its id and size (a token added or removed is a change);
      // every entry is read below. `executed_messages` moves with every delivery (its id is compared).
      fields: {
        asset_manager: SUI_AM_ORIGINAL,
        executed_messages: { id: '0xf27a50c222cf64096d5db33d474739e6f12cd42e5402e36354977d90968b2531' },
        hub_admin: 'a+Okr71Zg2BDhby6caqjZFkY4uI=',
        hub_chain_id: '146',
        hub_manager: 'hBc8tNx0aG/RUFTtx63pvTtmy3c=',
        hub_signers: ['j+8RuodLxj8534Fjab9yrEFO6ok='],
        id: SUI_RATE_LIMITS_STATE,
        latest_package_id: '0x7892534fced83e7445833e7d3e0ae8cb3eb8483e43903b293f3287ca079622f5',
        paused: false,
        publisher: { id: '0xa89984ca79f4ed43a8af22bb6c00ea79da9ec378f325c313f554db9112d50c16', module_name: 'rate_limits', package: '4a25336d949648eddf4b5cf78e46d67bc529efffe4a5cca5169164116a56ea48' },
        token_configs: { id: SUI_LIMITS_TABLE, size: '19' },
        version: '1',
      },
      moving: ['executed_messages.size'],
      objectVersion: 1144923002,
      watch: false,
      dynamicFields: [],
    },
    tokenLimit({ id: 'sodax-sui-rate-limit-sui', name: 'Sodax Sui rate limit: SUI', token: '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI', object: '0xfe7847fad9bbb3d9417e8de88564b3f0ce493a40a66eb514378d22fc6e72fd6f', limit: { max_available: '43825908585600', rate_per_second: '1217386349' }, objectVersion: 1144922998 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-usdc', name: 'Sodax Sui rate limit: USDC', token: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC', object: '0xf82dca4b4744a7ea482494217d3a0d637ba2315d83031319829c1350b076cb40', limit: { max_available: '30000000000', rate_per_second: '2777777' }, objectVersion: 1144923002 }),
    // Every other entry of the table (all 19 recorded, so a raised limit on any token fails; the keys listed once with
    // StateService/ListDynamicFields on 2026-12-18, read-only, and each id derived offline from the table and key).
    tokenLimit({ id: 'sodax-sui-rate-limit-balanced-dollar-0391', name: 'Sodax Sui rate limit: BALANCED_DOLLAR (0x0391…)', token: '0x03917a812fe4a6d6bc779c5ab53f8a80ba741f8af04121193fc44e0f662e2ceb::balanced_dollar::BALANCED_DOLLAR', object: '0xcc1de0501491d7be156bbfdebeb5f03c421c76ceb3c63aa66b895d327f4616e7', limit: { max_available: '10000000000000', rate_per_second: '23148148' }, objectVersion: 1097260115 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-wal-356a', name: 'Sodax Sui rate limit: WAL (0x356a…)', token: '0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL', object: '0xd1b027e4b3e4b2c7627618bc9e09234e01980718f524f0e7e81cf49ac33289d6', limit: { max_available: '359900000000000', rate_per_second: '33324074074' }, objectVersion: 1069786754 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-wbtc-0041', name: 'Sodax Sui rate limit: WBTC (0x0041…)', token: '0x0041f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::WBTC', object: '0x5123584372cf0d141ce6c9164dd47d7cd6f772223f4436c9686348701c3770b5', limit: { max_available: '13010000', rate_per_second: '1204' }, objectVersion: 1069786755 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-soda-0a03', name: 'Sodax Sui rate limit: SODA (0x0a03…)', token: '0x0a0393721732617a2a771535e83c0a46f04aeef7d03239bbbb1249bc0981b952::soda::SODA', object: '0x5fdbb7d594ae939913fb7f80965efda694ef00352c3916720787fcd7e95e1310', limit: { max_available: '500000000000000', rate_per_second: '2893518518' }, objectVersion: 1060587214 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-soda-1713', name: 'Sodax Sui rate limit: SODA (0x1713…)', token: '0x171342f6c764c67f1e6d4cf14defc10a07b8d149a4379827b8abe2c2089090dc::soda::SODA', object: '0xbf2b826b1d0cf6ac3350e8cd7056cf3015fca1a4e542977610fbf17f719cea29', limit: { max_available: '500000000000000', rate_per_second: '2893518518' }, objectVersion: 1144021327 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-usdt-375f', name: 'Sodax Sui rate limit: USDT (0x375f…)', token: '0x375f70cf2ae4c00bf37117d0c85a2c71545e6ee05c4a5c7d282cd66a4504b068::usdt::USDT', object: '0x8040efc65ec5fdddbcfbf310c569b2796fb0e22d06258a9c64af6bf0be468cde', limit: { max_available: '30000000000', rate_per_second: '2777777' }, objectVersion: 1127278375 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-cert-549e', name: 'Sodax Sui rate limit: CERT (0x549e…)', token: '0x549e8b69270defbfafd4f94e17ec44cdbdd99820b33bda2278dea3b9a32d3f55::cert::CERT', object: '0x549b0e12561bc65aa4f1925cd80208fa6e1083d617b941de4a068a594bf899e7', limit: { max_available: '11520000000000', rate_per_second: '1066666666' }, objectVersion: 1069786753 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-msui-922d', name: 'Sodax Sui rate limit: MSUI (0x922d…)', token: '0x922d15d7f55c13fd790f6e54397470ec592caa2b508df292a2e8553f3d3b274f::msui::MSUI', object: '0x94c78f73d5e2a0cb71b677e2c10c7455b67134cad732a7c3786c1edcfaaea27d', limit: { max_available: '11520000000000', rate_per_second: '1066666666' }, objectVersion: 1069786747 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-usdy-960b', name: 'Sodax Sui rate limit: USDY (0x960b…)', token: '0x960b531667636f39e85867775f52f6b1f220a058c4de786905bdf761e06a56bb::usdy::USDY', object: '0x38cfd4c66ec187bee93bd2241e1441f2123f88ab0a10a4045b5c87396c05d9a5', limit: { max_available: '8696000000', rate_per_second: '805185' }, objectVersion: 1069786752 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-navx-a99b', name: 'Sodax Sui rate limit: NAVX (0xa99b…)', token: '0xa99b8952d4f7d947ea77fe0ecdcc9e5fc0bcab2841d6e2a5aa00c3044e5544b5::navx::NAVX', object: '0xeb6836091de51c7aebe1b53e32f448b1fab3a63645c61b6f160be3a93bcf3663', limit: { max_available: '1118000000000000', rate_per_second: '103518518518' }, objectVersion: 1069786748 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-deep-deeb', name: 'Sodax Sui rate limit: DEEP (0xdeeb…)', token: '0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP', object: '0x48a758b8eda7034b2ea9999e9431e33375678c36d1e79bac848d785a379fc715', limit: { max_available: '660400000000', rate_per_second: '61148148' }, objectVersion: 1069786745 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-hasui-bde4', name: 'Sodax Sui rate limit: HASUI (0xbde4…)', token: '0xbde4ba4c2e274a60ce15c1cfff9e5c42e41654ac8b6d906a57efa4bd3c29f47d::hasui::HASUI', object: '0x88554014f38ed5115ea9e981c437418eb8e01e2c155eee8548446611c1274845', limit: { max_available: '11520000000000', rate_per_second: '1066666666' }, objectVersion: 1069786746 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-afsui-f325', name: 'Sodax Sui rate limit: AFSUI (0xf325…)', token: '0xf325ce1300e8dac124071d3152c5c5ee6174914f8bc2161e88329cf579246efc::afsui::AFSUI', object: '0x6feeef27839184fb23fc5535d312d2e2b0efc30d1b1c26f91f555fa05bcce2bf', limit: { max_available: '11520000000000', rate_per_second: '1066666666' }, objectVersion: 1069786744 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-bnusd-ff4d', name: 'Sodax Sui rate limit: BNUSD (0xff4d…)', token: '0xff4de2b2b57dd7611d2812d231a467d007b702a101fd5c7ad3b278257cddb507::bnusd::BNUSD', object: '0xb0d914c47c2f3763eb127e4558a3d5c486af3e56af26d9d52bdc5b056d6e1058', limit: { max_available: '10000000000000', rate_per_second: '23148148' }, objectVersion: 1144923000 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-usdsui-44f8', name: 'Sodax Sui rate limit: USDSUI (0x44f8…)', token: '0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI', object: '0x2092f7e200d7b2192ad88b54730ec3833bcb26b70c871775a81e78a15264501a', limit: { max_available: '10000000000', rate_per_second: '925925' }, objectVersion: 1133504222 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-yap-sui-83f1', name: 'Sodax Sui rate limit: YAP_SUI (0x83f1…)', token: '0x83f1bb8c91ecd1fd313344058b0eed94d63c54e41d8d1ae5bff1353443517d65::yap_sui::YAP_SUI', object: '0xc59d37fcdcee97b9b689d2a4ec5c2ebd656481db015a5983c5ee57951b6fed10', limit: { max_available: '11520000000000', rate_per_second: '1066666666' }, objectVersion: 1069786756 }),
    tokenLimit({ id: 'sodax-sui-rate-limit-trevin-sui-5028', name: 'Sodax Sui rate limit: TREVIN_SUI (0x5028…)', token: '0x502867b177303bf1bf226245fcdd3403c177e78d175a55a56c0602c7ff51c7fa::trevin_sui::TREVIN_SUI', object: '0x724d28ac59aa92ef5fd6ebb6fd0345d15a8d9e9a91e71109bfc4fd816f84d571', limit: { max_available: '11520000000000', rate_per_second: '1066666666' }, objectVersion: 1074007709 }),
    // The asset manager's AdminCap reaches the executor set: any use fails (kept beside the Config's listing).
    // The connection's AdminCap reaches only the State's validators and threshold (compared) and the State's dynamic
    // fields (listed): a use is a notice, as the rate limits' cap is.
    { ...suiCap({ id: 'sodax-sui-asset-manager-admin-cap', name: 'Sodax Sui asset manager AdminCap', object: '0xdfb3027814908203f8c7906175668005a3a613ddaea4fc14abe2f1a2a51912d6', type: `${SUI_AM_ORIGINAL}::asset_manager::AdminCap`, objectVersion: 1144922992 }), moveFails: true },
    suiCap({ id: 'sodax-sui-connection-admin-cap', name: 'Sodax Sui connection AdminCap', object: '0x980768c9b90ca2e3d8bc8b2617abda83ce1cc173a5e57d571721927c2df5af12', type: `${SUI_CONNECTION_ORIGINAL}::connectionv3::AdminCap`, objectVersion: 550343793 }),
    suiCap({ id: 'sodax-sui-rate-limits-admin-cap', name: 'Sodax Sui rate limits AdminCap', object: '0x5781a388855b379e816edd76708aab47984b0b0cc432c86f10095485651eaa97', type: `${SUI_RATE_LIMITS_ORIGINAL}::rate_limits::AdminCap`, objectVersion: 998336876 }),
    // The UpgradeCaps of the packages version 11 links to (found among the multisig's objects by their `package`,
    // 2026-12-18). A new version of one doesn't change what version 11 calls (its linkage is fixed), but it is Sodax
    // acting on the deposit path's code: watched as the asset manager's cap is.
    linkedCap({ id: 'sodax-sui-connection-upgrade-cap', name: 'Sodax Sui connection UpgradeCap', cap: '0x4a092cdb81710ae013db5e286142a8d3383239806ebbab6e7b9cc23843ad9f9f', package: '0x7fee13697e16c35acadce9b395e762aad015de8e817bac947638c33cbbaad64a', objectVersion: 629784215 }),
    linkedCap({ id: 'sodax-sui-rate-limits-upgrade-cap', name: 'Sodax Sui rate limits UpgradeCap', cap: '0x41f51d2dfce2a6dd589c2d117587c0aee3206ac720292ea7547d97885becb2a0', package: '0x7892534fced83e7445833e7d3e0ae8cb3eb8483e43903b293f3287ca079622f5', objectVersion: 667237587 }),
    linkedCap({ id: 'sodax-sui-dependency-upgrade-cap', name: 'Sodax Sui dependency 0x5a6a…f12e UpgradeCap', cap: '0x5ec2206b7b60f175e08fde6ae59a23733155e8a6594347a54a9a43439c20f88c', package: '0xae195d2f41acbd290738d306a6ff360d1a86e0c10544b6377e1988889b50caa4', objectVersion: 998336877 }),
    // Solana (piece M6c). Read 2026-12-18 about 19:15 UTC from PublicNode and the Solana Foundation at the finalized
    // commitment, agreeing on every value (about slot 482,979,405). One Squads v4 multisig, 2 of 3 with no time lock,
    // holds all of it through its vault 0: the three programs' code, the asset manager's config (where deposits go on
    // the hub) and the connection's config (who signs deliveries). Field names are the programs' published interfaces',
    // held to the bytes; the rate-limit program and its state are the ones the asset manager's config names, not the
    // older id in Sodax's SDK.
    solanaProgram({ id: 'sodax-solana-asset-manager', name: 'Sodax Solana asset manager', program: 'AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH', programData: 'xQdZRWaGxWURHguoFfGUUUkssR2Zf1noEi5Z1Na6sWz', lastDeploySlot: 423_546_071, size: 531_765, codeSha256: 'b0fda7ae23ebeaa4a177bf140d9e203812c3ffd3a50bbdb63aa2b4593bc3500a' }),
    solanaProgram({ id: 'sodax-solana-connection', name: 'Sodax Solana connection', program: 'GxS8i6D9qQjbSeniD487CnomUxU2pXt6V8P96T6MkUXB', programData: 'FoiTEQ29B13yZSrBQoBW7V75dSWUbmL6kjnsTi6BGNUL', lastDeploySlot: 462_390_283, size: 288_725, codeSha256: 'a5186263cfe7e4461dfeb9eedeec0c6bf24bd5ef147751b77754dbc07078fa6d' }),
    solanaProgram({ id: 'sodax-solana-rate-limit', name: 'Sodax Solana rate limit', program: SOLANA_RATE_LIMIT, programData: 'Fbh971sDdqPQFHETC3KtS8jSgDPeQV2XJsk5jun5LNnk', lastDeploySlot: 435_698_076, size: 400_381, codeSha256: '6b29902cf876208da548943ba837a222955c601db1f62e42d054e3d640132d06' }),
    {
      // Every field gate 1 hashes (the same 219 bytes, so `sha256` is gate 1's pin): no field moves with a deposit.
      ...solanaAccount({ id: 'sodax-solana-asset-manager-config', name: 'Sodax Solana asset manager config', address: SOLANA_AM_CONFIG, owner: SOLANA_AM, layout: 'sodax-asset-manager-config', size: 219 }),
      fields: { owner: SOLANA_VAULT, hubChainId: '146', hubAssetManager: HUB_ASSET_MANAGER, connectionProgram: SOLANA_CONNECTION, rateLimitProgram: SOLANA_RATE_LIMIT, rateLimitConfig: SOLANA_RATE_LIMIT_STATE, bump: '255', proposedOwner: SOLANA_VAULT, minRent: '1000000', rest: 'none' },
      sha256: '343b38dc6eda14e8d302a410eae1eef5005794252019aed9ada65dfdce6ce8b9',
    },
    {
      // Who signs deliveries to Solana. The message counter (`sn`) moves with every message and is left out.
      ...solanaAccount({ id: 'sodax-solana-connection-config', name: 'Sodax Solana connection config', address: '4sjRmizKHuBhaYihu4Lsn9ia7JQ9BBw1VcBDLA1vVYms', owner: SOLANA_CONNECTION, layout: 'sodax-connection-config', size: 724 }),
      fields: {
        admin: SOLANA_VAULT,
        chainId: '1',
        validators:
          '0x043579a23fc3de48cc320b590f6052f6a35f1e68aae6c4760c5d3bf4b307566318b9d5b7545f718f9a2aaef4771094886057f728d89a32fb230848a0b4b9bd4355 0x049f4af400518c3d970100dd0becb4c2114ec35f26e77d91559b0499dcd6e4a540314543b0bba66952eaaea6d56735c4f885dcb026259d2c7266e3939803e3bb54',
        threshold: '2',
        bump: '254',
        rest: '516 zero bytes',
      },
    },
    {
      // The rate-limit program's state (`State`), as the asset manager's config names it. Nothing in it moves. Its
      // `authority` is not the multisig's vault: a system account (read the same day), so most likely one plain key.
      ...solanaAccount({ id: 'sodax-solana-rate-limit-state', name: 'Sodax Solana rate-limit state', address: SOLANA_RATE_LIMIT_STATE, owner: SOLANA_RATE_LIMIT, layout: 'sodax-rate-limit-state', size: 654 }),
      fields: {
        paused: 'false',
        assetManager: SOLANA_AM,
        connection: SOLANA_CONNECTION,
        hubAdmin: '0x6be3a4afbd5983604385bcba71aaa3645918e2e2',
        hubManager: '0x84173cb4dc74686fd15054edc7ade9bd3b66cb77',
        hubChainId: '146',
        hubSigners: '0x8fef11ba874bc63f39df816369bf72ac414eea89',
        authority: '4u62r6nHHQKvG23j4zPjvwpQZB2sczf4LrKCMSyezpGU',
        bump: '255',
        rest: '456 zero bytes',
      },
      sha256: 'e09e637c059aa0e7e7bd62147b2da68084268a5498cb6ff743c3f1c42d5f0b47',
    },
    {
      // SOL's limit on payouts (`RateLimitConfig`, seeds "rate_limit" and the token, SOL's being all zero bytes) under
      // the rate-limit program the config names. Its rate and its cap are compared; `available` and `last_updated`
      // move with every payout and are left out, so the account has no hash here.
      ...solanaAccount({ id: 'sodax-solana-rate-limit-sol', name: 'Sodax Solana rate limit: SOL', address: '4BEPmfYvT6xio4Pdp62N9NHvRhtshiEUhAtiRfCrrPNQ', owner: SOLANA_RATE_LIMIT, layout: 'sodax-rate-limit-config', size: 82 }),
      fields: { ratePerSecond: '3491425', maxAvailable: '301659125189', isInitialized: 'true', tokenMint: SOLANA_SYSTEM_PROGRAM, bump: '254', rest: '8 zero bytes' },
    },
    {
      // USDC's limit on payouts, the same way (seeds "rate_limit" and the mint).
      ...solanaAccount({ id: 'sodax-solana-rate-limit-usdc', name: 'Sodax Solana rate limit: USDC', address: 'E3xNgkoW6xaXgFsL9T5XsoaKrYB625BoWciaJkGD9qPb', owner: SOLANA_RATE_LIMIT, layout: 'sodax-rate-limit-config', size: 82 }),
      fields: { ratePerSecond: '2777777', maxAvailable: '30000000000', isInitialized: 'true', tokenMint: SOLANA_USDC, bump: '248', rest: '8 zero bytes' },
    },
    {
      // The SOL vault (seed "vault_native"): owned by the asset manager; its balance is left out.
      ...solanaAccount({ id: 'sodax-solana-vault-sol', name: 'Sodax Solana SOL vault', address: 'FRNR8SpqXU3YL7FAeVqBf9vqU2An4SxS2pGYxXCrV4aY', owner: SOLANA_AM, layout: 'sodax-vault-native', size: 9 }),
      fields: { bump: '255', rest: 'none' },
      sha256: 'e84d6f1fd279c9a230edc2d5d229b3dcda814315f3087eb635416f193ec901fc',
    },
    {
      // The USDC vault (seeds "vault_seed" and the mint): a classic token account of the config, no delegate, no close
      // authority. Its balance is left out.
      ...solanaAccount({ id: 'sodax-solana-vault-usdc', name: 'Sodax Solana USDC vault', address: '28MrCrLHN8aoQd4KLX6dsqYxNZ6XxbZTeGb4a6bqBvhg', owner: SOLANA_TOKEN_PROGRAM, layout: 'token-account', size: 165 }),
      fields: { mint: SOLANA_USDC, owner: SOLANA_AM_CONFIG, delegate: 'none', state: 'initialized', isNative: 'none', delegatedAmount: '0', closeAuthority: 'none' },
    },
    {
      // The fee the asset manager takes from a USDC payout to a wallet with no USDC account yet
      // (`TokenAccountCreationFee`, seeds "ta_creation_account_seed" and the mint): 0.296 USDC. Not on the deposit path;
      // a payout to Solana is never a card today, but the multisig can change it with no upgrade, so it is compared.
      ...solanaAccount({ id: 'sodax-solana-usdc-account-fee', name: 'Sodax Solana USDC account-creation fee', address: 'BceGH9e9ncQ6cSHfuBytk9t86nZ7xBYRZhxEdmh526Rb', owner: SOLANA_AM, layout: 'sodax-token-account-fee', size: 48 }),
      fields: { token: SOLANA_USDC, fee: '296000', rest: 'none' },
      sha256: '1ecdeb7fc80ad189202230ebdc4cef58611b64a9cf008aa03aed417998faba2f',
    },
    {
      kind: 'solana-squads',
      id: 'sodax-solana-multisig',
      name: 'Sodax Solana Squads multisig',
      network: 'solana',
      multisig: SOLANA_MULTISIG,
      creator: 'FzqBt4mnqcqZT736Lr55ZyHb2qC7wFDCxzvTP8Pab9H7',
      configAuthority: null,
      threshold: 2,
      timeLock: 0,
      rentCollector: null,
      // Each with every permission (initiate, vote, execute).
      members: [
        { member: '5w23sWSKHvMXT7ooqjeKuQnQdDKNK1HjqBm5QZsf4xxf', permissions: 7 },
        { member: 'CZJDHH7kp6TpUQo7U5V2inh4zeYucuwSMwNwC9UQifA5', permissions: 7 },
        { member: 'D5VTeg8EiSc6wPWs5RU3jEqDNR7nmqiraWUNEMCv3ZBA', permissions: 7 },
      ],
      vaults: [{ index: 0, address: SOLANA_VAULT }],
      transactionIndex: 42,
    },
    ]),
    // Here, between Sodax's own records, so that the record keeps the order core's Solana entries name them in.
    SQUADS_V4_PROGRAM_RECORD,
    ...ownedBy('sodax', [
    // The programs' published interfaces: nothing reads them (the record's layouts are held to the bytes, not to
    // these), and one plain key, not the multisig, can rewrite them. A change is a notice only.
    idl({ id: 'sodax-solana-asset-manager-interface', name: 'Sodax Solana asset manager published interface', address: '2bLSKgpPTS4r5YSzCYFUfdzDn7pG4nVxRiMKPWFJjpHC', owner: SOLANA_AM, size: 4004, length: 2139, sha256: '97e7381ae61a0471668185c0f5658eb5f5f3bf9518f8b529fa0f9a16b1463323' }),
    idl({ id: 'sodax-solana-connection-interface', name: 'Sodax Solana connection published interface', address: 'BY4FjDeH6F2D1JAGNiJpqmp1fgBiUyXrKnrrU7EkLEzB', owner: SOLANA_CONNECTION, size: 2206, length: 1081, sha256: 'fdb0514fb79c66325c8926c3f5693ec1f3b4e308200e1dc10551f1c5ee227ae3' }),
    idl({ id: 'sodax-solana-rate-limit-interface', name: 'Sodax Solana rate limit published interface', address: 'AzK8Wn9R1rQHsQZ4kX58hP8tVpGoqrrx3t5izPUhqq4D', owner: SOLANA_RATE_LIMIT, size: 4014, length: 1985, sha256: '709838295f76c2e2d9566f1c92861961d1a2b1544fde168fddfcf59fc219a756' }),
    ]),
  ],
  // First read 2026-12-15 (06:36Z: Sonic 84,106,936, Base 70,631,196, Stellar 66,005,064); read again 2026-12-16
  // (17:08Z: Sonic 84,195,621, Base 71,253,073, Stellar 66,029,937) after the hub wallet's code, the vault, the hub
  // assets, the hub asset manager's settings and the message layer with its validators were added; again when Arbitrum
  // was added (20:02Z: Sonic 84,201,864, Base 71,305,190, Stellar 66,032,025, Arbitrum 533,941,660); and again, every
  // record above, when piece F4's five networks were added (the values below). Sui added 2026-12-18 (piece M5c), read
  // again about 02:57Z with the dynamic fields and linked caps, and about 03:36Z with every token's rate limit, its
  // checkpoint the lower of the two providers'. Solana added 2026-12-18 (piece M6c), about 19:15Z, and read
  // again, every Solana record, with each token's rate limit and the USDC account-creation fee; its slot the lower of
  // the two providers' answers.
  read: {
    date: '2026-12-16',
    at: { sonic: 84_205_294, base: 71_340_428, stellar: 66_033_455, arbitrum: 533_966_945, optimism: 160_929_864, polygon: 99_168_672, bnb: 139_757_820, avalanche: 103_309_030, ethereum: 26_645_748, sui: 357_165_550, solana: 482_989_279 },
    by: 'check-reviewed-programs sandbox-dev, both providers of each network agreeing, the asset managers\' settings and rate limits included (2026-12-16T22:03Z)',
  },
  sources: [
    'https://unpkg.com/@sodax/types@2.2.0/dist/chains/chains.js',
    'https://unpkg.com/@sodax/types@2.2.0/dist/common/constants.js',
    'https://docs.sodax.com/developers/deployments/mainnet',
    // The vault and the hub assets (`tokens.js`: each token's `hubAsset`, and the sodaUSDC `vault`).
    'https://unpkg.com/@sodax/types@2.2.0/dist/chains/tokens.js',
  ],
};
