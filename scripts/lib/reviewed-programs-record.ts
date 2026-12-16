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
// hub asset manager, which the Safe upgrades through it). Core's reviewed calls name every record they rely on in
// their `code` (packages/core/src/reviewed-programs.ts), the delivering asset manager on the other chain included.
//
// The partner fee row (piece D, D1089) rests on the `sodax-intents` implementation and code hash below: core's
// SODAX_FEE_READING pins the same two values (packages/core/test/reviewed-programs.test.ts holds them equal), so a new
// value here changes that pin in the same PR, after the two people have read the new code's fee lines.

/** How the record names a network: two EVM chains and Stellar's public network. */
export type ProgramNetwork = 'sonic' | 'base' | 'stellar';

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
  readonly network: 'sonic' | 'base';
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
  readonly network: 'sonic' | 'base';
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
  readonly network: 'stellar';
  readonly contract: string;
  /** hex of the instance's Wasm hash. */
  readonly wasmHash: string;
  /** The instance storage's `Admin` (a G… account or a C… contract). */
  readonly admin: string;
  /** When `admin` is an account: its signers and thresholds. */
  readonly adminAccount: StellarAccountRules | null;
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
  readonly network: 'sonic' | 'base';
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
  /** How "no upgrade path" was proven (for the two people; not compared). */
  readonly immutable: string;
}

export type ProgramRecord = EvmProxyRecord | SafeRecord | EvmPointedCodeRecord | StellarContractRecord;

export interface ReviewedProgramRecord {
  readonly networks: { readonly sonic: EvmNetworkRecord; readonly base: EvmNetworkRecord; readonly stellar: StellarNetworkRecord };
  readonly programs: readonly ProgramRecord[];
  /** When and where the values were read: the check's own run, from both providers. */
  readonly read: { readonly date: string; readonly at: Readonly<Record<ProgramNetwork, number>>; readonly by: string };
  /** Where each program's address and role come from (the values themselves come from the chain). */
  readonly sources: readonly string[];
}

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const SODAX_SAFE = '0x36bb43bed1338ab7d9f07e06bf5e330d4fdbfd6f';
/** Safe v1.4.1's L2 singleton, the same on both chains. */
const SAFE_L2_141 = '0x29fcb43b46531bca003ddc8fcb67ffe91900c762';
/** The Safe's fallback handler on both chains (read 2026-12-15, both providers). */
const SAFE_FALLBACK_HANDLER = '0xfd0732dc9e303f09fcef3a7388ad10a83459ec99';
/** The Safe proxy's runtime code hash (the same proxy bytecode on both chains). */
const SAFE_PROXY_CODE_HASH = '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c';
/** The four Sodax proxies' own runtime code hash (one proxy bytecode on both chains). */
const ERC1967_PROXY_CODE_HASH = '0x139b461b244cad2a51fd5729ee294b015238127b1a0a192a85c4265403f1d5b2';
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
const safe = (network: 'sonic' | 'base'): SafeRecord => ({
  kind: 'evm-safe',
  id: `sodax-owner-safe-${network}`,
  network,
  address: SODAX_SAFE,
  codeHash: SAFE_PROXY_CODE_HASH,
  singleton: SAFE_L2_141,
  threshold: 3,
  owners: SAFE_OWNERS,
  modules: [],
  guard: ZERO_ADDRESS,
  fallbackHandler: SAFE_FALLBACK_HANDLER,
});

export const REVIEWED_PROGRAM_RECORD: ReviewedProgramRecord = {
  networks: {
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
  },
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
        'Read 2026-12-16 at Sonic block 84,194,412 from both providers: the 7,502-byte runtime code, disassembled (PUSH data skipped), has no DELEGATECALL, CALLCODE, SELFDESTRUCT, CREATE or CREATE2; its EIP-1967 implementation, admin and beacon slots and its Ownable slot are zero; `proxiableUUID()` reverts. `implementation()` on the factory (eth_call) answers its slot 0 at the same block.',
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
    safe('sonic'),
    proxy({
      id: 'sodax-asset-manager-base',
      name: 'Sodax Asset Manager',
      network: 'base',
      proxy: '0x348be44f63a458be9c1b13d6fd8e99048f297bc3',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0x79f9b344bb64af1e89b0c3d20ded4f299f4ff262',
      implementationCodeHash: '0x08ff69160088f9042b1e7b9b8719a9998d3692b2ebc6a3aed4d63b242d289986',
    }),
    safe('base'),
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
    },
  ],
  // First read 2026-12-15 (06:36Z: Sonic 84,106,936, Base 70,631,196, Stellar 66,005,064); read again, every record
  // above, after the hub wallet's code, the vault and the hub assets were added (the values below).
  read: { date: '2026-12-16', at: { sonic: 84_194_639, base: 71_245_485, stellar: 66_029_633 }, by: 'check-reviewed-programs sandbox-dev, both providers of each network agreeing (2026-12-16T16:43Z)' },
  sources: [
    'https://unpkg.com/@sodax/types@2.2.0/dist/chains/chains.js',
    'https://unpkg.com/@sodax/types@2.2.0/dist/common/constants.js',
    'https://docs.sodax.com/developers/deployments/mainnet',
    // The vault and the hub assets (`tokens.js`: each token's `hubAsset`, and the sodaUSDC `vault`).
    'https://unpkg.com/@sodax/types@2.2.0/dist/chains/tokens.js',
  ],
};
