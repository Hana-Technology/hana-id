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
// The partner fee row (piece D, D1089) rests on the `sodax-intents` implementation and code hash below: core's
// SODAX_FEE_READING pins the same two values (packages/core/test/reviewed-programs.test.ts holds them equal), so a new
// value here changes that pin in the same PR, after the two people have read the new code's fee lines.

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
}

export type ProgramRecord = EvmProxyRecord | SafeRecord | StellarContractRecord;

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
/** Safe v1.4.1's L2 singleton, the same on Sonic and Base (a network whose Safe runs another singleton passes its own). */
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

const proxy = (r: Omit<EvmProxyRecord, 'kind' | 'owner' | 'eip1967Admin' | 'eip1967Beacon'>): EvmProxyRecord => ({ kind: 'evm-proxy', ...r, owner: SODAX_SAFE, eip1967Admin: ZERO_ADDRESS, eip1967Beacon: ZERO_ADDRESS });
/** The owner Safe's record on one EVM network of the record; `singleton` is its slot 0 (the code the Safe runs). */
const safe = (network: ProgramNetwork, singleton: string = SAFE_L2_141): SafeRecord => ({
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
    // Base: 2 s a block.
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
      proxy: '0x60c5681bd1db4e50735c4ca3386005a4ba4937c0',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0xe2cac39dc98b690e96aa0926ed48dbc8933b427b',
      implementationCodeHash: '0x63232785591059f647154aa606ca0e551a6876c277282ef506d587b992ebd8ca',
    }),
    proxy({
      id: 'sodax-hub-wallet-factory',
      name: 'Sodax Hub Wallet Factory',
      network: 'sonic',
      proxy: '0xa0ed3047d358648f2c0583b415cffca571fdb544',
      proxyCodeHash: ERC1967_PROXY_CODE_HASH,
      implementation: '0x0b45be992010f95d428c03cc67751827ed65cf9a',
      implementationCodeHash: '0xaaebc7a3da6ecbfda790ee44d350b042dc2d4ffbf74ef8af25a27a93a5537492',
    }),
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
  read: { date: '2026-12-15', at: { sonic: 84_106_936, base: 70_631_196, stellar: 66_005_064 }, by: 'check-reviewed-programs sandbox-dev, both providers of each network agreeing (2026-12-15T06:36Z)' },
  sources: [
    'https://unpkg.com/@sodax/types@2.2.0/dist/chains/chains.js',
    'https://unpkg.com/@sodax/types@2.2.0/dist/common/constants.js',
    'https://docs.sodax.com/developers/deployments/mainnet',
  ],
};
