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
// Updating the record is a re-review, never a way to make the check pass: change a value here only after the two
// people of the program review (docs/program-review.md, once piece C adds it) have read what changed, in the same PR as
// their note. docs/operations.md "Sodax upgrade watch" says what to do when the check fails.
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

/**
 * How the record names a network: a key of its own `networks` (Sonic, the hub; each Sodax spoke network by its Sodax
 * network id, as packages/core's sodax-networks.ts names it). A program names the network it is on by that key.
 */
export type ProgramNetwork = string;

export interface ProgramProvider {
  /** A public RPC endpoint with no key in it (https, no path beyond what the provider needs). */
  readonly url: string;
  /** Who runs it: the two providers of a network must be different operators. */
  readonly operator: string;
}

export interface EvmNetworkRecord {
  readonly kind: 'evm';
  readonly name: string;
  readonly chainId: number;
  /** The most the two providers' latest blocks may differ by (about two minutes of blocks): more, and one is behind. */
  readonly maxHeightGap: number;
  /** Exactly two, each run by a different operator; both must answer, and agree, for the check to pass. */
  readonly providers: readonly [ProgramProvider, ProgramProvider];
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

export type ProgramRecord = EvmProxyRecord | SafeRecord | EvmPointedCodeRecord | EvmStorageRecord | StellarContractRecord;

export type ProgramNetworkRecord = EvmNetworkRecord | StellarNetworkRecord;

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
/** Safe v1.4.1's L2 singleton, the same on Sonic, Base and Arbitrum (a network whose Safe runs another singleton passes its own). */
const SAFE_L2_141 = '0x29fcb43b46531bca003ddc8fcb67ffe91900c762';
/** The Safe's fallback handler on each EVM network (read 2026-12-15, Arbitrum's 2026-12-16; both providers). */
const SAFE_FALLBACK_HANDLER = '0xfd0732dc9e303f09fcef3a7388ad10a83459ec99';
/** The Safe proxy's runtime code hash (the same proxy bytecode on each EVM network). */
const SAFE_PROXY_CODE_HASH = '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c';
/** The Sodax proxies' own runtime code hash (one proxy bytecode on each EVM network). */
const ERC1967_PROXY_CODE_HASH = '0x139b461b244cad2a51fd5729ee294b015238127b1a0a192a85c4265403f1d5b2';
/** Sodax's message layer (`connection()`, ConnectionV3): one address on Sonic, Base and Arbitrum, a 170-byte UUPS proxy. */
const MESSAGE_LAYER = '0x4555ac13d7338d9e671584c1d118c06b2a3c88ed';
const MESSAGE_LAYER_PROXY_CODE_HASH = '0xe0073784e2bba9f7297fed4c51cbdb17bd3415678bc1e066ca152a8825f6249a';
/** The message validators (read 2026-12-16): the first two are also Base's and Arbitrum's whole set. */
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
/** The hub wallet factory's proxy on Sonic: its slot 0 names the hub wallet's code. */
const HUB_WALLET_FACTORY = '0xa0ed3047d358648f2c0583b415cffca571fdb544';
/** The hub asset tokens' implementation and its runtime code hash (one for all six; read 2026-12-16, both providers). */
const HUB_ASSET_IMPLEMENTATION = '0xaecbee3f1e3dfdf819357a4537da8d00f4140f07';
const HUB_ASSET_IMPLEMENTATION_CODE_HASH = '0x4e1035f904911a8d2d7c7ac43de6903ca9577b85589a3c702faf1ed910dc62c0';
/** The hub asset tokens' own proxy code: two 163-byte builds, one for the EURC pair and one for the other four. */
const HUB_ASSET_PROXY_CODE_HASH = '0xe02035ad941394e94fb4c4997c7d582c39e9248a55320e87003b248cb2b8f442';
const HUB_ASSET_EURC_PROXY_CODE_HASH = '0x60e4e91a18d9ef4bc48f6a6145691777fcc03c6f805c59455d69c23fd808d6a6';

const proxy = (r: Omit<EvmProxyRecord, 'kind' | 'owner' | 'eip1967Admin' | 'eip1967Beacon'> & { owner?: string }): EvmProxyRecord => ({ kind: 'evm-proxy', ...r, owner: r.owner ?? SODAX_SAFE, eip1967Admin: ZERO_ADDRESS, eip1967Beacon: ZERO_ADDRESS });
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
} satisfies Readonly<Record<ProgramNetwork, ProgramNetworkRecord>>;

export const REVIEWED_PROGRAM_RECORD: ReviewedProgramRecord<typeof NETWORKS> = {
  networks: NETWORKS,
  programs: [
    proxy({
      id: 'sodax-intents',
      name: 'Sodax Intents',
      network: 'sonic',
      proxy: '0x6382d6ccd780758c5e8a6123c33ee8f4472f96ef',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0x6695855f185e917b593d29b49fffeca02df6b512',
      implementationCodeHash: '0xf5b99b66c28ab974ffb041f3ae09cac9e3b422b04c78bbd7e36c14d60cdce4dd',
    }),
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
        'Read 2026-12-16 at Sonic block 84,194,412 from both providers: the 7,502-byte runtime code, disassembled (PUSH data skipped), has no DELEGATECALL, CALLCODE, SELFDESTRUCT, CREATE or CREATE2; its EIP-1967 implementation, admin and beacon slots and its Ownable slot are zero; `proxiableUUID()` reverts. `implementation()` on the factory (eth_call) answers its slot 0 at the same block. This covers the code only, not what it obeys: its `recvMessage` runs calls for the hub asset manager’s MPC caller (`setMpcCaller`) once that manager’s `relayMode` for the source chain is MPC (`setRelayMode`), one Safe transaction with no upgrade. Each network’s `relayMode` (`[30]`, `[27]`, `[23]`) is watched in `sodax-hub-asset-manager-settings`; the MPC caller itself is not (a mapping by address).',
    },
    {
      kind: 'evm-storage',
      id: 'sodax-hub-asset-manager-settings',
      name: 'Sodax Hub Asset Manager settings',
      network: 'sonic',
      contract: HUB_ASSET_MANAGER,
      layout:
        'AssetManager at implementation 0xe2cac39d…b427b: slot 0 `connection`, slot 1 `walletFactory`, slot 3 `spokeAssetManager` (mapping(uint256 => bytes)), slot 4 `assets` (mapping(uint256 => mapping(bytes => address))), slot 8 `relayMode` (mapping(uint256 => uint8)). Each slot read 2026-12-16 from both providers and equal to the getter (`connection()`, `walletFactory()`, `spokeAssetManager(c)`, `assets(c, token)`, `relayMode(c)`, eth_call) at the same block. Relay chain 30 is Base, 27 Stellar, 23 Arbitrum (its words read 2026-12-16 UTC the same way); an EVM token key is its 20 bytes, a Stellar one the 40-byte ScVal XDR of its contract address.',
      words: [
        { label: 'connection', slot: '0x0', value: addressWord(MESSAGE_LAYER) },
        { label: 'walletFactory', slot: '0x1', value: addressWord(HUB_WALLET_FACTORY) },
        // 0 is the message layer; a non-zero mode lets the MPC caller drive deposits and hub wallets for that chain.
        { label: 'relayMode[30]', slot: '0x8ff154b69b3b40c11effaf182586e40eb0e8eab5c2d51945cbe34b1b0bcf6e28', value: ZERO_WORD },
        { label: 'relayMode[27]', slot: '0xa7061849acf4dd50ca004db0f3783d22ac4c1e6e6ac4087d7aeaa0345df7c87b', value: ZERO_WORD },
        { label: 'relayMode[23]', slot: '0x69dd648f27f59b1ee254e03cc0e7f3101ebd5768b9ab5a13693b554f528fc0c5', value: ZERO_WORD },
        // Short bytes (20): the data and its length (2 × 20) in one word.
        { label: 'spokeAssetManager[30]', slot: '0x6117fee2f1274e1b392d2c3fe842478040a980d896757f38cbfe2ceebfa9f55f', value: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3000000000000000000000028' },
        // Long bytes (40, the Stellar asset manager's ScVal XDR): 2 × 40 + 1 in the slot, the data at keccak256(slot).
        { label: 'spokeAssetManager[27]', slot: '0x925be0b447003e4366d6addf976a9e5448b14e56ca3733fe4a9ca6f86b0dcbd5', value: numberWord(81) },
        { label: 'spokeAssetManager[27] data 0', slot: '0xf3a936dc33bb0cc67a4651ad8c2348ed7796c0eb914256cbe821e659ab4df1d3', value: '0x00000012000000018c5dec1c13bc3d86e5229f7a88a2c855ff236083b2af290a' },
        { label: 'spokeAssetManager[27] data 1', slot: '0xf3a936dc33bb0cc67a4651ad8c2348ed7796c0eb914256cbe821e659ab4df1d4', value: '0x8bc160663bf6f563000000000000000000000000000000000000000000000000' },
        { label: 'spokeAssetManager[23]', slot: '0x0f0519a40093d7edad68f12e2ec868fdf92a03df1cbec3e035c987d6b218f2f4', value: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3000000000000000000000028' },
        // What a deposit of each token mints on the hub (`overrideToken` re-points it).
        { label: 'assets[30][ETH]', slot: '0xc17aa066ad4087c6bd0a5a817dd9425f941370a971b89568f7daf6a4c0c1fe0e', value: addressWord('0x70178089842be7f8e4726b33f0d1569db8021faa') },
        { label: 'assets[30][USDC]', slot: '0xa8ee91b8b5881cdf7126af1e463c8d20576b1fd1596dc122af68f50b3c4e0297', value: addressWord('0x72e852545b024ddcbc5b70c1bcbdaa025164259c') },
        { label: 'assets[30][EURC]', slot: '0x03cce2394af1a49d8e2adc918736ca2aa3f42456cbc7a9d67ccd315fcab4d1f9', value: addressWord('0x228615a4e0cb4cb1a8931605301661db2782adb8') },
        { label: 'assets[27][XLM]', slot: '0x894d778b2de3c6a4454c701eb79e767dceee4446997e677c37bcbed75cc55116', value: addressWord('0x8ac68af223907fb1b893086601a3d99e00f2fa9d') },
        { label: 'assets[27][USDC]', slot: '0xd21fc6014cf8983dc6581025dea164d86a32e7ce206efd4f17497e6cd733f635', value: addressWord('0x348007b53f25a9a857ab8ea81ec9e3ccbcf440f2') },
        { label: 'assets[27][EURC]', slot: '0x4054ba8e5544d36f03f1b4a60654aba8ac93a334ccc66ff38419191af8294e1c', value: addressWord('0x93d5d2382f302fa78350c18b4df3ee0bd09b3945') },
        { label: 'assets[23][ETH]', slot: '0x11de9cc86bad71583a7d32680f25302de560b18cadd1e2985c9d2350a0a214b5', value: addressWord('0xdcd9578b51ef55239b6e68629d822a8d97c95b86') },
        { label: 'assets[23][USDC]', slot: '0x2f8911d0f435d6c9507b0247be768ff05a6a858a9bfdfd51ed2a7d8af86588a7', value: addressWord('0xdb7bda65c3a1c51d64dc4444e418684677334109') },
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
    hubAsset({ id: 'sodax-hub-asset-base-eth', name: 'Sodax hub asset: Base ETH', proxy: '0x70178089842be7f8e4726b33f0d1569db8021faa', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-base-usdc', name: 'Sodax hub asset: Base USDC', proxy: '0x72e852545b024ddcbc5b70c1bcbdaa025164259c', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-base-eurc', name: 'Sodax hub asset: Base EURC', proxy: '0x228615a4e0cb4cb1a8931605301661db2782adb8', proxyCodeHash: HUB_ASSET_EURC_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-stellar-xlm', name: 'Sodax hub asset: Stellar XLM', proxy: '0x8ac68af223907fb1b893086601a3d99e00f2fa9d', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-stellar-usdc', name: 'Sodax hub asset: Stellar USDC', proxy: '0x348007b53f25a9a857ab8ea81ec9e3ccbcf440f2', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-stellar-eurc', name: 'Sodax hub asset: Stellar EURC', proxy: '0x93d5d2382f302fa78350c18b4df3ee0bd09b3945', proxyCodeHash: HUB_ASSET_EURC_PROXY_CODE_HASH }),
    // Arbitrum's two (read 2026-12-16 UTC, both providers): the same implementation and the other four's proxy build.
    hubAsset({ id: 'sodax-hub-asset-arbitrum-eth', name: 'Sodax hub asset: Arbitrum ETH', proxy: '0xdcd9578b51ef55239b6e68629d822a8d97c95b86', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
    hubAsset({ id: 'sodax-hub-asset-arbitrum-usdc', name: 'Sodax hub asset: Arbitrum USDC', proxy: '0xdb7bda65c3a1c51d64dc4444e418684677334109', proxyCodeHash: HUB_ASSET_PROXY_CODE_HASH }),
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
    // Its nonce read 2026-12-16T19:58Z at Arbitrum block 533,940,518 and again 21:18Z at 533,958,157 (`nonce()` and
    // slot 5), both providers agreeing (D1140).
    safe('arbitrum', { nonce: 24 }),
  ],
  // First read 2026-12-15 (06:36Z: Sonic 84,106,936, Base 70,631,196, Stellar 66,005,064); read again 2026-12-16
  // (17:08Z: Sonic 84,195,621, Base 71,253,073, Stellar 66,029,937) after the hub wallet's code, the vault, the hub
  // assets, the hub asset manager's settings and the message layer with its validators were added; and again, every
  // record above, when Arbitrum was added (the values below).
  read: { date: '2026-12-16', at: { sonic: 84_201_864, base: 71_305_190, stellar: 66_032_025, arbitrum: 533_941_660 }, by: 'check-reviewed-programs sandbox-dev, both providers of each network agreeing (2026-12-16T20:02Z)' },
  sources: [
    'https://unpkg.com/@sodax/types@2.2.0/dist/chains/chains.js',
    'https://unpkg.com/@sodax/types@2.2.0/dist/common/constants.js',
    'https://docs.sodax.com/developers/deployments/mainnet',
    // The vault and the hub assets (`tokens.js`: each token's `hubAsset`, and the sodaUSDC `vault`).
    'https://unpkg.com/@sodax/types@2.2.0/dist/chains/tokens.js',
  ],
};
