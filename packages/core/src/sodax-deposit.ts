// The Sodax deposit reader (D476, D492): what a deposit to Sodax's spoke asset manager on one of Sodax's networks
// (sodax-networks.ts: EVM networks, Stellar, Sui and Solana) does, read strictly from the signed bytes. One reader for every caller:
// the mainnet demo (mainnet-demo.ts, in the vault and in the approval window) maps its result to its own refusals, cap
// and prices; the approval window's Sodax rows read the same result. Moved here unchanged from mainnet-demo.ts (same
// checks, same order, same words, so some still say "the demo"; the demo's tests and a differential test against its
// old logic pin that nothing changed), then made general for many EVM networks with no change for Base and Stellar
// (test/sodax-f1-differential.test.ts runs the code before and after over every fixture).
//
// A deposit is either read completely or not read: `readSodaxDeposit` and the per-chain readers never throw, and
// return `not_sodax` (not a call to Sodax's asset manager), `unread` (a Sodax call this reader can't vouch for, with the
// reason and the words), or one of `deposit` (no hub calls), `swap` (exactly Sodax's two swap hub calls) and `bridge`
// (exactly the four calls of a bridge between two members of one Sodax bridge vault). The decoders are the approval
// page's own (decode/), which accept only canonical encodings, so what is read here is what the chain executes. Nothing
// here reads a key or the network: the hub wallet is derived offline.
//
// SECURITY: every Sodax deposit's spoke `to` must be the signing address's own hub wallet on the deposit's own network
// (its relay id; checked before the hub calls are read); a swap's intent must be the user's own (creator, source chain
// and address), with no named solver, no intent data (no partner fee, no delivery hook; a caller that passes
// `fees: 'read'` also takes exactly one partner fee entry, read whole, and nothing else), not partly fillable, and a
// deadline that exists and, unless the caller only shows the receiver, is still ahead and at most an hour away; a bridge spends exactly
// the deposit. A swap or bridge may deliver only to a network the caller's listing has, and a swap's output is a listed
// asset of that destination network, never another network's. What comes out goes to the user's own wallet when the
// caller passes the user's wallets, and is only read (canonically) when it passes 'shown'.
//
// Sonic itself (the hub, relay id 146) is a destination only for a caller whose listing has its own `hub` member: a
// swap then pays out to the user's EVM address there, in S or a token that member lists, named by its own address on
// Sonic and never by hub asset (sonicDestination). A USDC bridge then also delivers on Sonic, if that member lists
// Sonic's USDC (the vault's own member there, sodax-networks.ts SODAX_USDC_VAULT_HUB_MEMBER): its fourth hub call is a
// plain `transfer` of exactly the converted amount on Sonic's USDC itself, to the user's EVM address
// (sonicBridgeDelivery). Without the member, a swap or bridge to Sonic is to a chain the caller doesn't list, or a
// withdrawal of no listed member, as before.
//
// The USDT bridge (sodax-networks.ts SODAX_BRIDGE_VAULTS, its USDT row: the sodaUSDT vault, Base's and Arbitrum's USDT
// and Sonic's USDT) is read only for a caller whose `hub` member lists Sonic's USDT; for every other caller a USDT
// deposit with bridge calls reads as before, a bridge of an asset other than USDC. The deposited hub asset picks the
// vault, and every later call is bound to it: a call that names the other vault, or a withdrawal of the other vault's
// member, is not read. Stellar, Sui and Solana have no USDT member, so no USDT bridge starts or ends there.
//
// Solana and Sui (stage A1) are destinations: a swap or bridge from Base, Arbitrum or Stellar may pay out there, to the
// user's own Solana or Sui address, when the caller's listing has that network and its wallets name that address.
// A deposit signed on Sui mainnet is read by readSodaxSuiDeposit (piece M5b); the whole-request reader only takes a Sui
// deposit from an explicitly decoded mainnet Sodax request. One signed on Solana mainnet is read by
// readSodaxSolanaDeposit (piece M6b); the whole-request reader likewise takes a Solana deposit only from an explicitly
// decoded mainnet Sodax request (the decoder's `sodaxSolana` option, which only the staff demo passes).
import { type AbiType, type AbiValue, decodeAbiParameters, decodeFunctionData, parseFunctionSignature } from './decode/abi.ts';
import type { DecodedEvmTx } from './decode/evm.ts';
import type { DecodedApproval } from './decode/request.ts';
import type { StellarContractCall, StellarInvocation, StellarScVal, StellarTransaction } from './decode/stellar.ts';
import { keccak_256 } from '@noble/hashes/sha3';
import { STRKEY_VERSION, checksumEvmAddress, decodeStrKey, encodeStrKey, parseSolanaAddress, parseSuiAddress, solanaAddress } from './addresses.ts';
import { base58 } from '@scure/base';
import { bytesEqual, concatBytes, from0xHex, toHex } from './bytes.ts';
import { SOLANA_SYSTEM_PROGRAM, type SolanaMessage } from './solana/codec.ts';
import { type SodaxSolanaCodecReason, SOLANA_COMPUTE_BUDGET_PROGRAM, sodaxSolanaHubMessage, sodaxSolanaNativeToken, sodaxSolanaTransferCall, solanaComputeBudget } from './solana/sodax.ts';
import { SOLANA_TOKEN_PROGRAM, solanaTokenAccountBytes } from './solana/token.ts';
import { type SuiArgument, type SuiCallArg, type SuiObjectRef, type SuiPureBytesRefusal, type SuiTransactionData, SUI_MAX_GAS_COINS, isSuiCoinReservation, suiPureBytes } from './sui/codec.ts';
import {
  SODAX_BRIDGE_VAULTS,
  SODAX_HUB_DESTINATION,
  SODAX_NETWORKS,
  SODAX_USDC_VAULT_MEMBERS,
  type SodaxBridgeVault,
  type SodaxDestination,
  type SodaxDestinationName,
  type SodaxEvmNetwork,
  type SodaxNetwork,
  type SodaxNetworkId,
  type SodaxNetworkName,
  type SodaxSolanaNetwork,
  type SodaxStellarNetwork,
  type SodaxSuiNetwork,
  type SodaxUsdcVaultMember,
  type SodaxVaultMember,
} from './sodax-networks.ts';

export {
  SODAX_HUB_DESTINATION,
  SODAX_NETWORKS,
  SODAX_USDC_VAULT_MEMBERS,
  type SodaxDestination,
  type SodaxDestinationName,
  type SodaxEvmNetwork,
  type SodaxNetwork,
  type SodaxNetworkId,
  type SodaxNetworkName,
  type SodaxSolanaNetwork,
  type SodaxStellarNetwork,
  type SodaxSuiNetwork,
  type SodaxUsdcVaultMember,
} from './sodax-networks.ts';

/** The chain family a Sodax spoke deposit is made on. */
export type SodaxSpokeChain = 'evm' | 'stellar' | 'sui' | 'solana';
// Solana was payout only before plan piece M6b.
/** The chain family a swap or bridge may deliver on: every spoke family (Solana's included). */
export type SodaxDestinationChain = SodaxSpokeChain;

/** One member of the USDC bridge (a sodaUSDC vault member), with its network's family, name and relay id beside it. */
export interface SodaxBridgeAsset<Chain extends SodaxSpokeChain = SodaxSpokeChain> {
  readonly hubAsset: string;
  /** The spoke token's decimals: what the amount on that network is in. */
  readonly decimals: number;
  readonly chain: Chain;
  /** The member's network's name (sodax-networks.ts). */
  readonly chainName: SodaxNetworkName;
  /** Sodax's relay id for the spoke: what the hub wallet derives from, with the user's address on it. */
  readonly relayChainId: number;
}

/** The network with id `id`, if Sodax has one. */
export const sodaxNetworkById = (id: string): SodaxNetwork | undefined => SODAX_NETWORKS.find((n) => n.id === id);
/** The EVM network with chain id `chainId`, if Sodax has one. */
export const sodaxEvmNetwork = (chainId: number): SodaxEvmNetwork | undefined => SODAX_NETWORKS.find((n): n is SodaxEvmNetwork => n.kind === 'evm' && n.chainId === chainId);
/**
 * The network named `name` (a read bridge's or swap's `toChain`, `fromChain`), if Sodax has one. Names are unique
 * (checked when this module loads), so a name is the network.
 */
export const sodaxNetworkNamed = (name: string): SodaxNetwork | undefined => SODAX_NETWORKS.find((n) => n.name === name);

/** The table's invariants, checked once when this module loads: a broken table is a build that can't read Sodax. */
function checkedNetworks(): { readonly stellar: SodaxStellarNetwork; readonly sui: SodaxSuiNetwork; readonly solana: SodaxSolanaNetwork } {
  const unique = (values: readonly unknown[]): boolean => new Set(values).size === values.length;
  const evm = SODAX_NETWORKS.filter((n): n is SodaxEvmNetwork => n.kind === 'evm');
  const stellar = SODAX_NETWORKS.filter((n): n is SodaxStellarNetwork => n.kind === 'stellar');
  const sui = SODAX_NETWORKS.filter((n): n is SodaxSuiNetwork => n.kind === 'sui');
  const solana = SODAX_NETWORKS.filter((n): n is SodaxSolanaNetwork => n.kind === 'solana');
  const all: readonly SodaxDestination[] = SODAX_NETWORKS;
  if (!unique(all.map((n) => n.id)) || !unique(all.map((n) => n.name)) || !unique(all.map((n) => n.relayChainId)) || !unique(evm.map((n) => n.chainId))) {
    throw new Error('Sodax networks: an id, a name, a relay id or a chain id is listed twice');
  }
  // A payout on Sonic is found by the hub's own relay id and named Sonic: no spoke network may have either.
  if (all.some((n) => n.relayChainId === SODAX_HUB_DESTINATION.relayChainId || (n.name as string) === SODAX_HUB_DESTINATION.name)) {
    throw new Error('Sodax networks: a spoke network with the hub’s own relay id or name');
  }
  // An id names entries, records and note paths (`sodax-{id}-swap`): lower-case letters and digits only.
  if (!all.every((n) => /^[a-z][a-z0-9]*$/u.test(n.id) && Number.isSafeInteger(n.relayChainId) && n.relayChainId > 0) || !evm.every((n) => Number.isSafeInteger(n.chainId) && n.chainId > 0)) {
    throw new Error('Sodax networks: a malformed id, chain id or relay id');
  }
  if (stellar.length !== 1) throw new Error('Sodax networks: the reader reads exactly one Stellar network');
  // One Sui network, its objects named exactly: a package, object or chain id in another spelling would match nothing.
  const suiId = /^0x[0-9a-f]{64}$/u;
  const object = (o: { readonly objectId: string; readonly initialSharedVersion: bigint }): boolean => suiId.test(o.objectId) && typeof o.initialSharedVersion === 'bigint' && o.initialSharedVersion > 0n;
  if (sui.length !== 1 || !sui.every((n) => suiId.test(n.assetManager.package) && object(n.config) && object(n.connection) && n.config.objectId !== n.connection.objectId && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u.test(n.chainIdentifier))) {
    throw new Error('Sodax networks: the reader reads exactly one Sui network, named exactly');
  }
  // One Solana network, every account a distinct 32-byte address in its one base58 spelling, and the hub it hands
  // deposits to the hub asset manager the bridge pins: an account in another spelling would match nothing.
  const solanaKey = (a: string): boolean => {
    try {
      return base58.decode(a).length === 32 && base58.encode(base58.decode(a)) === a;
    } catch {
      return false;
    }
  };
  const accountsOf = (n: SodaxSolanaNetwork): readonly string[] => [
    n.assetManager.program,
    n.assetManager.programData,
    n.connection.program,
    n.connection.programData,
    n.connection.config,
    n.config,
    n.nativeVault,
    n.authority,
    ...Object.keys(n.tokenVaults),
    ...Object.values(n.tokenVaults),
  ];
  if (
    solana.length !== 1 ||
    !solana.every((n) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u.test(n.genesisHash) && accountsOf(n).every(solanaKey) && unique(accountsOf(n)) && n.hub.chainId === 146 && /^0x[0-9a-fA-F]{40}$/u.test(n.hub.assetManager))
  ) {
    throw new Error('Sodax networks: the reader reads exactly one Solana network, named exactly');
  }
  checkSodaxBridgeVaults(SODAX_BRIDGE_VAULTS);
  return { stellar: stellar[0] as SodaxStellarNetwork, sui: sui[0] as SodaxSuiNetwork, solana: solana[0] as SodaxSolanaNetwork };
}
/**
 * The vault's members as the bridge needs them, checked when this module loads (and by test, with sets that break each
 * rule): each spoke member on a Sodax network, one per network, and every hub asset once, the hub member's (Sonic's
 * USDC) included, so a withdrawal names one member or the other, never both. Throws for anything else.
 */
export function checkSodaxVaultMembers(members: readonly SodaxVaultMember[], hubMember: { readonly hubAsset: string }): void {
  const unique = (values: readonly unknown[]): boolean => new Set(values).size === values.length;
  if (!members.every((m) => sodaxNetworkById(m.network) !== undefined) || !unique([...members, hubMember].map((m) => m.hubAsset.toLowerCase())) || !unique(members.map((m) => m.network))) {
    throw new Error('Sodax networks: a vault member on no network, or listed twice');
  }
}
/**
 * The bridge vaults as the bridge needs them, checked when this module loads (and by test, with tables that break each
 * rule): each vault's members by checkSodaxVaultMembers; each vault, each symbol and each hub asset (spoke and hub
 * members alike) in exactly one row, so a deposited hub asset picks one vault and a withdrawal can name a member of
 * that vault only; a vault is never also a member; and USDC's row first (the one every caller reads). Throws for
 * anything else.
 */
export function checkSodaxBridgeVaults(vaults: readonly SodaxBridgeVault[]): void {
  const unique = (values: readonly unknown[]): boolean => new Set(values).size === values.length;
  for (const v of vaults) checkSodaxVaultMembers(v.members, v.hubMember);
  const assets = vaults.flatMap((v) => [...v.members, v.hubMember].map((m) => m.hubAsset.toLowerCase()));
  const addresses = vaults.map((v) => v.vault.toLowerCase());
  if (vaults[0]?.symbol !== 'USDC' || !unique(vaults.map((v) => v.symbol)) || !unique(addresses) || !unique(assets) || assets.some((a) => addresses.includes(a))) {
    throw new Error('Sodax networks: a bridge vault, its token or a member in more than one row');
  }
}
const { stellar: STELLAR_NETWORK, sui: SUI_NETWORK, solana: SOLANA_NETWORK } = checkedNetworks();
export { SUI_NETWORK as SODAX_SUI, SOLANA_NETWORK as SODAX_SOLANA };

const networkOf = (m: SodaxVaultMember): SodaxNetwork => sodaxNetworkById(m.network) as SodaxNetwork;
const bridgeAsset = (m: SodaxUsdcVaultMember): SodaxBridgeAsset => {
  const n = networkOf(m);
  return Object.freeze({ hubAsset: m.hubAsset, decimals: m.decimals, chain: n.kind, chainName: n.name, relayChainId: n.relayChainId });
};

/**
 * Sodax's programs the reader accepts, from @sodax/sdk 2.2.0's packaged config (identifiers 2026-11-06 and 2026-11-09,
 * pinned by test/mainnet-demo.test.ts and test/sodax-deposit.test.ts): the spoke networks with their asset managers
 * (sodax-networks.ts), the intents contract and the hub wallet factory on the hub (Sonic), and the USDC bridge between
 * the sodaUSDC vault's members (the vault, the hub asset manager, and each member's USDC hub asset with its spoke
 * decimals). A Sodax redeploy of any of these fails closed: nothing to the new address is read.
 */
export const SODAX = Object.freeze({
  /** Sodax's spoke networks (sodax-networks.ts). */
  networks: SODAX_NETWORKS,
  /** Sodax's spoke asset manager per network, from `networks`: EIP-55 by EVM chain id, and the Stellar contract (C…). */
  assetManagers: Object.freeze({
    evm: Object.freeze(Object.fromEntries(SODAX_NETWORKS.filter((n): n is SodaxEvmNetwork => n.kind === 'evm').map((n) => [n.chainId, n.assetManager]))) as Readonly<Record<number, string>>,
    stellar: STELLAR_NETWORK.assetManager,
  }),
  /** The Stellar network the Stellar asset manager is on. */
  stellarNetworkPassphrase: STELLAR_NETWORK.networkPassphrase,
  /** Sodax's intents contract on the hub (Sonic). */
  intents: '0x6382D6ccD780758C5e8A6123c33ee8F4472F96ef',
  /** Sodax's hub wallet factory on Sonic, which a user's hub wallet derives from (sodaxHubWallet). */
  hubWalletFactory: '0xA0ed3047D358648F2C0583B415CffCA571FDB544',
  bridge: Object.freeze({
    /** The sodaUSDC vault (sodax-networks.ts SODAX_BRIDGE_VAULTS, its USDC row). */
    vault: (SODAX_BRIDGE_VAULTS[0] as SodaxBridgeVault).vault,
    hubAssetManager: '0x60c5681bD1DB4e50735c4cA3386005A4BA4937C0',
    /** The sodaUSDC vault's members (sodax-networks.ts SODAX_USDC_VAULT_MEMBERS), each with its network's facts. */
    usdc: Object.freeze(SODAX_USDC_VAULT_MEMBERS.map(bridgeAsset)) as readonly SodaxBridgeAsset[],
  }),
});

/** An asset the caller lists: what a deposit may spend and what a swap may pay out. */
export interface SodaxListedAsset {
  readonly symbol: string;
  readonly decimals: number;
  /** The asset's Sodax hub asset on Sonic (what a Sodax deposit's hub calls must spend), when Sodax lists it. */
  readonly sodaxHubAsset?: string;
}

/**
 * The assets the caller lists, per network (the mainnet demo passes MAINNET_DEMO). A deposit of an asset not listed is
 * `unread` (`unlisted_asset`), and a swap into one is `unread` (`unknown_call`). The listed entry itself is returned,
 * so a caller can value it with its own fields. The listing also decides which of Sodax's networks exist for the
 * caller: a swap or bridge to a network it doesn't have (an EVM chain id it has no entry for) is read exactly as a
 * swap or bridge to a network Sodax doesn't have. `S` is the type of Sui's entries, which readSodaxSuiDeposit returns
 * (the demo lists them with prices and the reviewed reading with their network and token), and `L` Solana's, which
 * readSodaxSolanaDeposit returns: a caller that only pays out on Solana (the demo today) lists them unpriced.
 */
export interface SodaxAssetListing<A extends SodaxListedAsset = SodaxListedAsset, S extends SodaxListedAsset = SodaxListedAsset, L extends SodaxListedAsset = SodaxListedAsset> {
  /** By EVM chain id: the native asset and ERC-20 tokens by EIP-55 address. */
  readonly evm: Readonly<Record<number, { readonly native: A; readonly tokens: Readonly<Record<string, A>> }>>;
  /** The native asset and classic assets by `CODE:ISSUER`, each with its Stellar asset contract (C…). */
  readonly stellar: { readonly native: A & { readonly assetContract: string }; readonly assets: Readonly<Record<string, A & { readonly assetContract: string }>> };
  /**
   * Solana: SOL and tokens by mint (base58). A swap or bridge pays out there only when the receivers can receive there
   * (listedNetworks), and a Solana deposit (readSodaxSolanaDeposit) spends one of these. Absent: neither.
   */
  readonly solana?: SodaxSolanaListing<L>;
  /**
   * Sui: SUI and coins by coin type, as Sui prints it in full (`0x` and 64 lowercase hex characters, `::module::NAME`).
   * A swap or bridge pays out there only when the receivers can receive there (listedNetworks), and a Sui deposit
   * (readSodaxSuiDeposit) spends one of these. Absent: neither.
   */
  readonly sui?: SodaxSuiListing<S>;
  /**
   * The hub's own network, Sonic (146): its coin S and its tokens by EIP-55 address (sodax-sonic.ts lists them), for a
   * swap that starts or pays out on Sonic itself. A swap pays out on Sonic only for a listing with this member
   * (checkSwapDestination: S or one of these tokens, by its own address, to the user's EVM address); without it, a
   * swap to Sonic is a swap to a chain the caller doesn't list, as before. Absent: neither.
   */
  readonly hub?: SodaxHubListing;
}

/** What may be spent and paid out on the hub's own network, Sonic: S, and tokens by their own EIP-55 address. */
export interface SodaxHubListing<H extends SodaxListedAsset = SodaxListedAsset> {
  readonly native: H;
  readonly tokens: Readonly<Record<string, H>>;
}

/** What may be deposited on Sui and paid out there: SUI, and coins by their full coin type. */
export interface SodaxSuiListing<S extends SodaxListedAsset = SodaxListedAsset> {
  readonly native: S;
  readonly tokens: Readonly<Record<string, S>>;
}

/** What may be deposited on Solana and paid out there: SOL, and tokens by mint (base58). */
export interface SodaxSolanaListing<L extends SodaxListedAsset = SodaxListedAsset> {
  readonly native: L;
  readonly tokens: Readonly<Record<string, L>>;
}

/**
 * What a swap may pay out on a network a caller only pays out on (Solana or Sui, for the mainnet demo today): its coin
 * and its tokens, by mint on Solana and by coin type on Sui.
 */
export interface SodaxPayoutListing {
  readonly native: SodaxListedAsset;
  readonly tokens: Readonly<Record<string, SodaxListedAsset>>;
}

/**
 * Who a bridge or a swap may deliver to. `wallets`: the user's own addresses, which the recipient must be (compared in
 * the encoded form the hub receives). This is the only mode that checks where the output goes.
 *
 * `'shown'` is NOT a safety check: it skips two checks. The recipient is only read (canonically, so it can be shown),
 * never bound to the user's wallets, and a swap's deadline isn't held to be still ahead and within the hour (the
 * device's clock could disagree).
 * It is only for a caller that shows the recipient and the deadline to the user after another party (the vault) has
 * read the same bytes with `wallets` and refused anything else. Omitted: a bridge or a swap is `unread`. In every mode
 * the deposit's spoke `to` must be the signing address's own hub wallet (checked offline from the signing address).
 */
export type SodaxReceivers = { readonly wallets: SodaxWallets } | 'shown';

/**
 * The user's own addresses, as the session holds them: the EVM address and the Stellar account always, the Solana
 * address and the Sui address only when the session has them (a build with that chain's switch on). A swap or bridge
 * to Solana or Sui is delivered only to the address named here; with none, it isn't the user's own.
 */
export interface SodaxWallets {
  readonly evm: string;
  readonly stellar: string;
  readonly solana?: string;
  readonly sui?: string;
}

/** A deposit's spoke side, for the hub wallet and intent checks: its network, its `to`, its signer and the time. */
export interface SodaxSpokeDeposit {
  /** The network the deposit is made on: which relay id and address encoding the hub wallet derives from. */
  readonly network: SodaxNetwork;
  /** The deposit's `to` bytes, hex with or without `0x`. */
  readonly to: string;
  /** The signing address on the source chain. */
  readonly signer: string;
  /** The server-corrected time, which a swap's deadline is compared with. */
  readonly nowMs: number;
}

/** A read Sodax bridge: always 1:1, less a partner fee where one is read (`fee`). */
export interface SodaxBridge {
  /** The token bridged: its vault's (sodax-networks.ts SODAX_BRIDGE_VAULTS), the same on both ends. */
  readonly symbol: SodaxBridgeVault['symbol'];
  /** The amount as a decimal number ("1", "0.25"): what leaves the source chain and, without a `fee`, arrives on the destination. */
  readonly amount: string;
  readonly fromChain: SodaxBridgeAsset['chainName'];
  readonly toChain: SodaxDestinationName;
  /** On the destination network: StrKey G…, EIP-55 0x…, a Solana address (base58) or a Sui address (0x and 64 hex). */
  readonly recipient: string;
  /** The partner fee taken out of it on the way, only when the caller passed `bridgeFee: 'read'` and the bridge has one. */
  readonly fee?: SodaxBridgeFee;
}

/**
 * A bridge's partner fee, as `buildBridgeData` encodes one: a transfer of the vault's own token between the deposit and
 * the withdrawal. The withdrawal is exactly the rest, delivered in whole units of the destination's decimals (what
 * doesn't make one, less than the smallest unit, stays in the user's Sodax wallet).
 */
export interface SodaxBridgeFee {
  /** In the bridged token's smallest unit where the bridge starts, rounded up. */
  readonly amount: bigint;
  /** An account on Sodax's hub (Sonic), EIP-55; never the zero address. */
  readonly receiver: string;
  /** What arrives after the fee, in the token's smallest unit on the destination network; never 0. */
  readonly delivered: bigint;
}

/**
 * A swap's partner fee, read from the intent's `data` (only with `fees: 'read'`): exactly `uint8(1) ‖ abi.encode(uint256
 * fee, address receiver)`, Sodax's single fee entry. Sodax's intents contract (the implementation the review read,
 * reviewed-programs.ts SODAX_FEE_READING) pulls `inputAmount + fee` of the input token from the hub wallet when the
 * intent is created and pays exactly `fee` of it to `receiver` on the hub (Sonic) when the intent is filled; nothing
 * there checks the fee against anything.
 */
export interface SodaxSwapFee {
  /** In the input asset's smallest unit; never 0. */
  readonly amount: bigint;
  /** An account on Sodax's hub (Sonic), EIP-55; never the zero address. */
  readonly receiver: string;
}

/** A read Sodax swap that pays out on a spoke network: where its output goes and its terms, from the intent. */
export interface SodaxSpokeSwap {
  readonly toChain: SodaxNetworkName;
  /** On the destination chain: StrKey G…, EIP-55 0x…, a Solana address (base58) or a Sui address (0x and 64 hex). */
  readonly recipient: string;
  /** The intent's minimum output as a decimal number ("1.234"), in the output asset's decimals. Never checked against a value. */
  readonly minimumOutput: string;
  /** The symbol `minimumOutput` is in. */
  readonly outputSymbol: string;
  /**
   * The intent's output token: the hub asset on Sonic (EIP-55, as the caller's listing has it) of the listed asset on
   * the destination network that `outputSymbol` and `minimumOutput` are read from. What identifies the output; a
   * symbol alone may name more than one token.
   */
  readonly outputHubAsset: string;
  /**
   * The hub approval to the intents contract (at most the deposit), in the deposited asset's smallest unit. For a swap
   * that starts on Sonic (sodax-sonic-intent.ts), what the intent takes from the sender: exactly its input amount.
   */
  readonly approved: bigint;
  /** The intent's input amount (at most `approved`), in the deposited asset's smallest unit. */
  readonly inputAmount: bigint;
  /** The intent's minimum output, in the output asset's smallest unit. */
  readonly minOutputAmount: bigint;
  /** Unix seconds; never 0. */
  readonly deadline: bigint;
  readonly intentId: bigint;
  /** The partner fee, only when the caller passed `fees: 'read'` and the intent carries one; `inputAmount + fee ≤ approved`. */
  readonly fee?: SodaxSwapFee;
}

/**
 * A read Sodax swap that pays out on Sonic itself, only for a caller whose listing has a `hub` member: the same terms,
 * its output named by its own token on Sonic (no hub asset names a Sonic token), paid to the user's EVM address there.
 */
export interface SodaxSonicSwap extends Omit<SodaxSpokeSwap, 'toChain' | 'outputHubAsset'> {
  readonly toChain: typeof SODAX_HUB_DESTINATION.name;
  /**
   * The intent's output token on Sonic, EIP-55: the zero address for S, else the listed Sonic token's own address. What
   * identifies the output, with `toChain`; `outputSymbol` and `minimumOutput` are the listed entry's.
   */
  readonly outputToken: string;
}

/** A read Sodax swap: its output on a spoke network (by hub asset) or on Sonic itself (by token). */
export type SodaxSwap = SodaxSpokeSwap | SodaxSonicSwap;

/** Whether a read swap pays out on Sonic itself (its output is then named by `outputToken`, not by hub asset). */
export const paysOutOnSonic = (swap: SodaxSwap): swap is SodaxSonicSwap => swap.toChain === SODAX_HUB_DESTINATION.name;

/** What a deposit's hub calls do beyond spending the deposit: a bridge or a swap, each with its read recipient. */
export type SodaxRoute = { readonly bridge: SodaxBridge } | { readonly swap: SodaxSwap };

/**
 * Why a Sodax call isn't read. `unknown_call`: not a shape this reader vouches for. `wrong_destination`: funds would
 * reach a hub wallet, creator, source or recipient that isn't the user's own. `unlisted_asset`: a deposit of an asset
 * the listing doesn't have (`why` names it: "the token 0x…"). `malformed`: something didn't decode at all (no words).
 */
export type SodaxUnreadReason = 'unknown_call' | 'wrong_destination' | 'unlisted_asset' | 'malformed';

export type SodaxUnread = { readonly kind: 'unread'; readonly reason: Exclude<SodaxUnreadReason, 'malformed'>; readonly why: string } | { readonly kind: 'unread'; readonly reason: 'malformed'; readonly why: null };

/** A read deposit: what it spends, and the hub wallet it goes to first (the signer's own). */
export interface SodaxDepositFacts<A extends SodaxListedAsset = SodaxListedAsset> {
  readonly chain: SodaxSpokeChain;
  /** The listing's own entry for the deposited asset. */
  readonly asset: A;
  readonly native: boolean;
  /** In the deposited asset's smallest unit. */
  readonly amount: bigint;
  /** The signing address's own hub wallet, EIP-55: the deposit's spoke `to`. */
  readonly hubWallet: string;
  /**
   * Native value the transaction sends beside the deposit, in the native asset's smallest unit: on EVM a token
   * deposit's `value` (it goes to the asset manager too; 0 for a native deposit, whose value is its amount), on
   * Stellar and Sui 0 (the call moves only the deposit).
   */
  readonly extraNativeValue: bigint;
  /** The most the transaction's network fee can be, in the native asset's smallest unit (wei, stroops, MIST: Sui's gas budget). */
  readonly maxFee: bigint;
}

export type SodaxDepositReading<A extends SodaxListedAsset = SodaxListedAsset> =
  | { readonly kind: 'not_sodax' }
  | SodaxUnread
  | (SodaxDepositFacts<A> & ({ readonly kind: 'deposit' } | { readonly kind: 'swap'; readonly swap: SodaxSwap } | { readonly kind: 'bridge'; readonly bridge: SodaxBridge }));

export interface SodaxReadOptions<A extends SodaxListedAsset = SodaxListedAsset> {
  readonly listing: SodaxAssetListing<A, A>;
  /** Who a bridge or swap may deliver to (SodaxReceivers); without it both are `unread`. */
  readonly receivers?: SodaxReceivers;
  /** The server-corrected time. */
  readonly nowMs: number;
  /**
   * `'read'`: a swap's intent may carry exactly one partner fee entry (SodaxSwapFee), returned as `swap.fee`. Omitted
   * (the mainnet demo, which refuses every fee): any intent data is `unknown_call`, as before.
   */
  readonly fees?: 'read';
  /** `'read'`: a bridge may carry exactly one partner fee (SodaxBridgeFee). Omitted: one with a fee is `unknown_call`. */
  readonly bridgeFee?: 'read';
}

// ---- not read: thrown inside, returned outside ----

class Unread extends Error {
  constructor(
    readonly reason: Exclude<SodaxUnreadReason, 'malformed'>,
    readonly why: string,
  ) {
    super(why);
  }
}
const unknownCall = (why: string): never => {
  throw new Unread('unknown_call', why);
};
const wrongDestination = (why: string): never => {
  throw new Unread('wrong_destination', why);
};
const unlisted = (what: string): never => {
  throw new Unread('unlisted_asset', what);
};

/** Runs a read; an Unread becomes its result, anything else thrown (a byte string that doesn't decode) `malformed`. */
function reading<T>(read: () => T): T | SodaxUnread {
  try {
    return read();
  } catch (e) {
    if (e instanceof Unread) return { kind: 'unread', reason: e.reason, why: e.why };
    return { kind: 'unread', reason: 'malformed', why: null };
  }
}

const eq = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

// ---- the Sodax hub calls a deposit may carry ----

const fn = (sig: string) => parseFunctionSignature(sig);
const ERC20_APPROVE = fn('approve(address,uint256)');
const VAULT_DEPOSIT = fn('deposit(address,uint256)');
const VAULT_WITHDRAW = fn('withdraw(address,uint256)');
const SODAX_SPOKE_TRANSFER = fn('transfer(address,bytes,uint256,bytes)');
const ERC20_TRANSFER = fn('transfer(address,uint256)');
const SODAX_CREATE_INTENT = fn('createIntent((uint256,address,address,address,uint256,uint256,uint256,bool,uint256,uint256,bytes,bytes,address,bytes))');
const HUB_CALLS: readonly AbiType[] = fn('f((address,uint256,bytes)[])').params;

const uintOf = (v: AbiValue | undefined): bigint => (v && (v.kind === 'uint' || v.kind === 'int') ? v.value : unknownCall('a malformed argument'));
const addressOf = (v: AbiValue | undefined): string => (v && v.kind === 'address' ? v.value : unknownCall('a malformed argument'));
const bytesOf = (v: AbiValue | undefined): string => (v && v.kind === 'bytes' ? v.value : unknownCall('a malformed argument'));

function decodeOr(fnAbi: ReturnType<typeof fn>, data: Uint8Array, what: string): AbiValue[] {
  try {
    return decodeFunctionData(fnAbi, data);
  } catch {
    return unknownCall(what);
  }
}

/**
 * A Sodax deposit's spoke side and `data` (relayed to the hub and run by the user's hub wallet). The spoke `to` is
 * always exactly the signing address's own hub wallet, whatever the `data`; a call without `spoke` is not read. The
 * `data` is empty; or exactly `[approve(intents, g) on hubAsset, createIntent(intent) on intents]` with g ≤ amount,
 * the intent's input the hub asset and its input amount ≤ g, and the intent itself the user's own (checkSwapIntent);
 * or exactly the four calls of a USDC ⇄ USDC bridge (checkBridgeCalls). So the funds reach the signer's own hub wallet,
 * the hub calls can spend at most the deposited amount of the deposited asset, and what comes out is delivered to the
 * user's own wallet. Returns the bridge or swap it found, or `null` for empty `data`; throws Unread for anything else.
 * Internal: only the entry points that first check the contract and the network (readSodaxDeposit,
 * readSodaxEvmDeposit, readSodaxStellarDeposit) reach it, so no caller can read hub calls without those checks (the
 * export that checked neither was removed after the reader's review).
 */
function hubCalls(dataHex: string, hubAsset: string | undefined, amount: bigint, listing: SodaxAssetListing, receivers?: SodaxReceivers, spoke?: SodaxSpokeDeposit, fees?: 'read', bridgeFee?: 'read'): SodaxRoute | null {
  if (!spoke) return unknownCall('a Sodax deposit whose hub wallet can’t be checked');
  checkSpokeHubWallet(spoke);
  const data = from0xHex(dataHex.startsWith('0x') ? dataHex : `0x${dataHex}`);
  if (data.length === 0) return null;
  if (!hubAsset) return unknownCall('a Sodax deposit of an asset with no known hub asset');
  let calls: AbiValue[];
  try {
    calls = decodeAbiParameters(HUB_CALLS, data);
  } catch {
    return unknownCall('Sodax hub calls that don’t decode');
  }
  const list = calls[0];
  if (!list || list.kind !== 'array') return unknownCall('Sodax hub calls of an unexpected shape');
  if (list.items.length === 4 || (bridgeFee === 'read' && list.items.length === 5)) return { bridge: checkBridgeCalls(list.items, hubAsset, amount, receivers, listing, spoke.network, bridgeFee) };
  if (list.items.length !== 2) return unknownCall('Sodax hub calls of an unexpected shape');
  const [approveCall, intentCall] = list.items.map((c) => (c.kind === 'tuple' ? c.items : unknownCall('a malformed hub call')));
  if (!eq(addressOf(approveCall![0]), hubAsset) || uintOf(approveCall![1]) !== 0n) unknownCall('a hub call on another contract');
  const approveArgs = decodeOr(ERC20_APPROVE, from0xHex(bytesOf(approveCall![2])), 'a hub call other than approve');
  if (!eq(addressOf(approveArgs[0]), SODAX.intents)) unknownCall('a hub approval to another spender');
  const gross = uintOf(approveArgs[1]);
  if (gross > amount) unknownCall('a hub approval above the deposit');
  if (!eq(addressOf(intentCall![0]), SODAX.intents) || uintOf(intentCall![1]) !== 0n) unknownCall('a hub call on another contract');
  const intentArgs = decodeOr(SODAX_CREATE_INTENT, from0xHex(bytesOf(intentCall![2])), 'a hub call other than createIntent');
  const intent = intentArgs[0];
  if (!intent || intent.kind !== 'tuple') return unknownCall('a malformed intent');
  if (!eq(addressOf(intent.items[2]), hubAsset)) unknownCall('an intent spending another asset');
  if (uintOf(intent.items[4]) > gross) unknownCall('an intent above its approval');
  return { swap: checkSwapIntent(intent.items, gross, spoke, listing, receivers, fees) };
}

/**
 * The Sodax networks the caller's listing has, in the table's order: each EVM network it lists by chain id, and Stellar
 * (every listing has it), then Sui and Solana when it lists them and `receivers` can receive there (the popup's
 * 'shown', or wallets that name the session's address on that network). What a swap or bridge may deliver to: for
 * this caller, any other network is not Sodax's. So a session with no Solana or Sui address (a build with that switch
 * off, or an SDK that doesn't take that chain) reads every request exactly as before Solana and Sui were added.
 */
function listedNetworks(listing: SodaxAssetListing, receivers: SodaxReceivers | undefined): SodaxDestination[] {
  const receives = (kind: 'solana' | 'sui'): boolean => receivers === 'shown' || (receivers !== undefined && receivers.wallets[kind] !== undefined);
  const spoke = (n: SodaxNetwork): boolean => {
    switch (n.kind) {
      case 'evm':
        return Object.hasOwn(listing.evm, n.chainId);
      case 'stellar':
        return true;
      case 'sui':
      case 'solana':
        // As a destination, today's rule (stage A1): only where the receivers can receive on that network.
        return payoutListingOf(listing, n.kind) !== undefined && receives(n.kind);
    }
  };
  return SODAX_NETWORKS.filter(spoke);
}

/** The listing's assets on Solana or Sui, if it has that network (an own property only). */
function payoutListingOf(listing: SodaxAssetListing, kind: 'solana' | 'sui'): SodaxPayoutListing | undefined {
  return Object.hasOwn(listing, kind) ? listing[kind] : undefined;
}

/**
 * The asset the listing has on the destination network `to` whose Sodax hub asset is `hubAsset`, if any: what a swap's
 * output may be. Only that network's assets: a hub asset of another network is never read as this one's token. Its
 * `decimals` are also the units of an intent's minimum output, which Sodax's SDK passes through unscaled from a quote in
 * the destination token's smallest unit. A hub asset's own `decimals()` on Sonic answers 0, so it can't be used for this.
 */
function outputAsset(listing: SodaxAssetListing, to: SodaxDestination, hubAsset: string): SodaxListedAsset | undefined {
  const chain = to.kind === 'evm' ? (Object.hasOwn(listing.evm, to.chainId) ? listing.evm[to.chainId] : undefined) : undefined;
  const payout = to.kind === 'solana' || to.kind === 'sui' ? payoutListingOf(listing, to.kind) : undefined;
  const listed: SodaxListedAsset[] =
    to.kind === 'evm'
      ? chain
        ? [chain.native, ...Object.values(chain.tokens)]
        : []
      : to.kind === 'stellar'
        ? [listing.stellar.native, ...Object.values(listing.stellar.assets)]
        : payout
          ? [payout.native, ...Object.values(payout.tokens)]
          : [];
  return listed.find((a) => a.sodaxHubAsset !== undefined && eq(a.sodaxHubAsset, hubAsset));
}

/**
 * A swap's intent, as `constructCreateIntentData` encodes it with no delivery hook: created by the signing address's
 * own hub wallet, from the signing address on the deposit's chain, for a listed asset on a Sodax chain, delivered to the
 * user's own wallet there, with no named solver and no intent data (with `fees: 'read'`: none, or exactly one partner
 * fee entry, swapFeeEntry, whose fee and the input together are at most the approval), not partly fillable (so the
 * minimum is a total), and with a deadline that exists, is still ahead and is at most an hour away (after it anyone may
 * cancel, refunding the input; nothing here reads a cancel). The intents contract's fill never reads the deadline: a
 * fill stays possible after it until someone cancels, so the intent's minimum output is the only price protection. The
 * intent's id, minimum output and fee aren't checked against a value; they are returned to be shown.
 *
 * Three parts, in this order (the order decides which refusal a request gets): the source (checkDepositSwapSource,
 * the deposit's own), the destination (checkSwapDestination) and the intent's terms (checkSwapTerms). A reader for an
 * intent created some other way checks its own source and shares the other two.
 */
function checkSwapIntent(items: readonly AbiValue[], gross: bigint, spoke: SodaxSpokeDeposit, listing: SodaxAssetListing, receivers: SodaxReceivers | undefined, fees?: 'read'): SodaxSwap {
  if (!receivers) return unknownCall('a swap whose recipient can’t be checked');
  checkDepositSwapSource(items, spoke);
  const to = checkSwapDestination(items, listing, receivers);
  return checkSwapTerms(items, gross, spoke.nowMs, receivers, to, fees);
}

/**
 * A deposit's swap intent comes from the deposit itself: created by the signing address's own hub wallet on the
 * deposit's network, naming that network's relay id as its source chain and the signing address (as Sodax encodes it
 * there) as its source address.
 */
function checkDepositSwapSource(items: readonly AbiValue[], spoke: SodaxSpokeDeposit): void {
  // The source is the deposit's own network: its relay id, as the hub wallet derives from it.
  const src = spoke.network;
  if (!eq(addressOf(items[1]), sodaxHubWalletOf(src.id, spoke.signer))) wrongDestination('a swap created for another hub wallet');
  if (uintOf(items[8]) !== BigInt(src.relayChainId)) wrongDestination('a swap that names another source chain');
  if (!eq(bytesOf(items[10]), `0x${toHex(encodedSodaxAddress(src.kind, spoke.signer))}`)) wrongDestination('a swap that names another source address');
}

/**
 * Where a swap pays out, as checkSwapDestination read it: a spoke network and its asset found by hub asset, or Sonic
 * itself and its asset found by the token's own address there (`outputToken`, EIP-55; the zero address for S).
 */
type SwapDestination =
  | { readonly dst: SodaxDestination; readonly recipient: string; readonly output: SodaxListedAsset }
  | { readonly dst: typeof SODAX_HUB_DESTINATION; readonly recipient: string; readonly output: SodaxListedAsset; readonly outputToken: string };

/**
 * A swap intent's destination: a network the caller lists (its relay id), the user's own wallet there (ownRecipient),
 * and an asset the listing has on that network (outputAsset, by hub asset); or, only for a listing with a `hub` member,
 * Sonic itself (sonicDestination). Without that member, a swap to Sonic is to a chain the caller doesn't list.
 */
function checkSwapDestination(items: readonly AbiValue[], listing: SodaxAssetListing, receivers: SodaxReceivers): SwapDestination {
  const dstChain = uintOf(items[9]);
  // Sonic, the hub's own relay id, which no spoke network has (checkedNetworks): only with the listing's `hub` member.
  const hub = Object.hasOwn(listing, 'hub') ? listing.hub : undefined;
  if (hub !== undefined && dstChain === BigInt(SODAX_HUB_DESTINATION.relayChainId)) return sonicDestination(items, hub, receivers);
  // The destination by its relay id, among the networks the caller lists only.
  const dst = listedNetworks(listing, receivers).find((n) => BigInt(n.relayChainId) === dstChain);
  if (!dst) return wrongDestination('a swap to a chain the demo doesn’t list');
  const recipient = ownRecipient(bytesOf(items[11]), dst.kind, receivers);
  const output = outputAsset(listing, dst, addressOf(items[3]));
  if (!output) return unknownCall('a swap into an asset the demo doesn’t list');
  return { dst, recipient, output };
}

/**
 * A payout on Sonic itself (the Intents contract transfers the output straight to `dstAddress` there): the recipient
 * by ownRecipient's EVM rule (exactly 20 bytes, the user's one EVM address), and the output S (the zero address) or a
 * token `hub` lists, by its own address on Sonic. Never by hub asset: a hub asset named for Sonic matches nothing here,
 * as a Sonic token or S named for another network matches nothing there (outputAsset). The same words as a spoke
 * payout's refusals; and never the token the intent spends.
 */
function sonicDestination(items: readonly AbiValue[], hub: SodaxHubListing, receivers: SodaxReceivers): SwapDestination {
  const recipient = ownRecipient(bytesOf(items[11]), 'evm', receivers);
  const token = addressOf(items[3]);
  // `tokens` only as hub's own member, as every other hub reader takes it: inherited, hub lists no tokens.
  const tokens = Object.hasOwn(hub, 'tokens') ? hub.tokens : {};
  const output = eq(token, ZERO_ADDRESS) ? hub.native : Object.entries(tokens).find(([a]) => eq(a, token))?.[1];
  if (!output) return unknownCall('a swap into an asset the demo doesn’t list');
  // On Sonic a swap's input and output are both tokens there: one into the very token it spends is no swap (S into S
  // included). A deposit's input is a hub asset, which no Sonic token is; the check holds for every reader all the same.
  if (eq(addressOf(items[2]), token)) return unknownCall('a swap into the asset it spends');
  return { dst: SODAX_HUB_DESTINATION, recipient, output, outputToken: checksumEvmAddress(from0xHex(token)) };
}

/**
 * A swap intent's terms, whatever its source: no named solver, no intent data but (with `fees: 'read'`) one partner fee
 * entry within the approval `gross`, not partly fillable, and a deadline that exists and (unless `receivers` is
 * 'shown') is after `nowMs` and at most an hour away. Returns the swap's reading, paid out to `to`.
 */
function checkSwapTerms(items: readonly AbiValue[], gross: bigint, nowMs: number, receivers: SodaxReceivers, to: SwapDestination, fees?: 'read'): SodaxSwap {
  const { recipient, output } = to;
  if (!eq(addressOf(items[12]), ZERO_ADDRESS)) unknownCall('a swap only a named solver can fill');
  const data = from0xHex(bytesOf(items[13]));
  const fee = data.length === 0 ? undefined : fees === 'read' ? swapFeeEntry(data) : unknownCall('a swap carrying a fee or delivery data');
  // The contract pulls inputAmount + fee from the hub wallet: more than the approval, and the intent can't be created.
  if (fee && uintOf(items[4]) + fee.amount > gross) unknownCall('an intent and its fee above their approval');
  const partial = items[7];
  if (!partial || partial.kind !== 'bool' || partial.value) unknownCall('a swap that can be partly filled');
  const deadline = uintOf(items[6]);
  // The deadline must be after now and at most an hour away. It doesn't end the intent: the contract's fill never reads
  // it, so a fill stays possible after it until someone cancels (anyone may then), and the minimum output is the only
  // price protection; what it bounds is how long only the creator can cancel. No margin: Sodax's SDK sets a deadline 5 minutes after the hub's
  // latest block and Hana's sample 10 minutes after the device's clock, far more than the server-corrected clock is
  // off from either. The popup's clock is the device's: it could disagree with the vault's and hide a swap's details,
  // so only the vault applies both limits (it has already done so by the time the popup shows the request). 'shown'
  // skips them: it is not a check (SodaxReceivers).
  const nowSeconds = BigInt(Math.floor(nowMs / 1000));
  if (deadline === 0n || (receivers !== 'shown' && (deadline <= nowSeconds || deadline > nowSeconds + BigInt(SWAP_DEADLINE_LIMIT_SECONDS)))) unknownCall('a swap with no deadline, a past one, or one more than an hour away');
  const minOutputAmount = uintOf(items[5]);
  // On Sonic the output is named by its token there; on a spoke network by its hub asset, field for field as before.
  if ('outputToken' in to) {
    return {
      toChain: to.dst.name,
      recipient,
      minimumOutput: decimalAmount(minOutputAmount, output.decimals),
      outputSymbol: output.symbol,
      outputToken: to.outputToken,
      approved: gross,
      inputAmount: uintOf(items[4]),
      minOutputAmount,
      deadline,
      intentId: uintOf(items[0]),
      ...(fee ? { fee } : {}),
    };
  }
  return {
    toChain: to.dst.name,
    recipient,
    minimumOutput: decimalAmount(minOutputAmount, output.decimals),
    outputSymbol: output.symbol,
    outputHubAsset: output.sodaxHubAsset as string,
    approved: gross,
    inputAmount: uintOf(items[4]),
    minOutputAmount,
    deadline,
    intentId: uintOf(items[0]),
    ...(fee ? { fee } : {}),
  };
}

/** Sodax's single fee entry's type byte (IntentDataLib's TYPE_FEE). */
const INTENT_DATA_FEE = 1;
/** The fee entry: the type byte, then `abi.encode(uint256 fee, address receiver)`, two words. */
const FEE_ENTRY_LENGTH = 65;

/**
 * An intent's `data` as exactly one partner fee entry, as `createIntentFeeData` encodes it: 65 bytes, the type byte 1,
 * the fee as a word (above 0), the receiver as a word with 12 zero bytes then a non-zero address. Anything else (an
 * array envelope, which can hold several fee entries of which the chain pays the first that isn't fee 0 to the zero
 * address; a hook; a delivery entry;
 * a type the contract ignores; trailing bytes; a dirty or zero address; a zero fee) is not read.
 */
function swapFeeEntry(data: Uint8Array): SodaxSwapFee {
  if (data.length !== FEE_ENTRY_LENGTH || data[0] !== INTENT_DATA_FEE) return unknownCall('a swap carrying intent data other than one partner fee');
  const amount = BigInt(`0x${toHex(data.subarray(1, 33))}`);
  const word = data.subarray(33, 65);
  if (word.subarray(0, 12).some((b) => b !== 0)) return unknownCall('a partner fee with a malformed receiver');
  const receiver = word.subarray(12);
  if (amount === 0n || receiver.every((b) => b === 0)) return unknownCall('a partner fee of nothing, or to no one');
  return { amount, receiver: checksumEvmAddress(receiver) };
}

/**
 * Whether a bridge's withdrawal names the source vault's member on Sonic itself (its row's `hubMember`: Sonic's USDC
 * or Sonic's USDT) and the caller takes it there: its listing has a `hub` member (an own property, its `tokens` one too) that
 * lists that token, and the source isn't that member (a bridge from Sonic back to Sonic is not read, as a bridge back to any
 * source's own network isn't).
 */
function deliversOnSonic(listing: SodaxAssetListing, src: BridgeSource, withdrawAsset: string): boolean {
  const member = src.vault.hubMember.hubAsset;
  const hub = Object.hasOwn(listing, 'hub') ? listing.hub : undefined;
  return hub !== undefined && Object.hasOwn(hub, 'tokens') && eq(withdrawAsset, member) && !eq(src.hubAsset, member) && Object.keys(hub.tokens).some((a) => eq(a, member));
}

/**
 * The bridge vaults `listing` reads (SODAX_BRIDGE_VAULTS, in its order): the USDC vault for every caller; the USDT vault
 * only when the listing has its own `hub` member whose own `tokens` list Sonic's USDT (that vault's member there). For
 * every other caller a USDT deposit with the bridge's four calls reads as a bridge of an asset other than USDC, as
 * before the USDT vault was read.
 */
function bridgeVaultsOf(listing: SodaxAssetListing): readonly SodaxBridgeVault[] {
  const hub = Object.hasOwn(listing, 'hub') ? listing.hub : undefined;
  const takes = (v: SodaxBridgeVault): boolean => v.symbol === 'USDC' || (hub !== undefined && Object.hasOwn(hub, 'tokens') && Object.keys(hub.tokens).some((a) => eq(a, v.hubMember.hubAsset)));
  return SODAX_BRIDGE_VAULTS.filter(takes);
}
/** The words for a bridge of a token no vault `vaults` lists: "a bridge of an asset other than USDC" (or "USDC or USDT"). */
const otherAsset = (vaults: readonly SodaxBridgeVault[]): string => `a bridge of an asset other than ${vaults.map((v) => v.symbol).join(' or ')}`;

/**
 * The end of a bridge to Sonic itself, after its approval and deposit: the withdrawal of exactly w = amount ×
 * 10^(18−srcDecimals) of the source vault's member on Sonic (Sonic's USDC, or Sonic's USDT) from that vault, then, as
 * the fourth call, a plain `transfer(recipient, delivered)` on that token itself (the vault's member there: no hub asset
 * manager and no hub asset in between), with no value, delivered = w / 10^12 exactly (no dust either way), to the
 * user's one EVM address (ownRecipient's EVM rule). Every other target (the other vault's member on Sonic included),
 * function, value, amount or recipient is not read, with the spoke bridge's words. Nothing on Sonic is signed by the
 * user: the hub wallet runs these calls.
 */
function sonicBridgeDelivery(withdraw: readonly AbiValue[], transferCall: AbiValue, withdrawn: bigint, src: BridgeSource, amount: bigint, receivers: SodaxReceivers, afterFee: boolean): { readonly bridge: Omit<SodaxBridge, 'fromChain'>; readonly delivered: bigint } {
  const member = src.vault.hubMember;
  if (uintOf(withdraw[1]) !== withdrawn) unknownCall('a bridge withdrawal that differs from the deposit');
  const [to, sent] = bridgeCall(transferCall, member.hubAsset, ERC20_TRANSFER, 'transfer');
  const delivered = uintOf(sent);
  if (!deliversAll(delivered, member.decimals, withdrawn, afterFee)) unknownCall('a bridge delivering a different amount');
  const recipient = ownRecipient(addressOf(to), 'evm', receivers);
  return { bridge: { symbol: src.vault.symbol, amount: decimalAmount(amount, src.decimals), toChain: SODAX_HUB_DESTINATION.name, recipient }, delivered };
}

/** Whether `delivered` is all of `withdrawn`: exactly or, after a fee, in whole units as Sodax's SDK rounds it down. */
function deliversAll(delivered: bigint, decimals: number, withdrawn: bigint, afterFee: boolean): boolean {
  const unit = 10n ** BigInt(18 - decimals);
  return afterFee ? delivered > 0n && delivered === withdrawn / unit : delivered * unit === withdrawn;
}

/** A bridge's partner fee: exactly `transfer(partner, fee)` of the vault's own token, above 0 and below `deposited`. */
function bridgeFeeEntry(item: AbiValue, vault: string, deposited: bigint): { readonly amount: bigint; readonly receiver: string } {
  const [to, sent] = bridgeCall(item, vault, ERC20_TRANSFER, 'transfer');
  const receiver = addressOf(to);
  const amount = uintOf(sent);
  if (amount === 0n || amount >= deposited || eq(receiver, ZERO_ADDRESS)) unknownCall('a partner fee of nothing, of everything, or to no one');
  return { amount, receiver };
}

/** One hub call of the bridge: on exactly `target`, with no value, its calldata decoded as exactly `what`. */
function bridgeCall(item: AbiValue, target: string, what: ReturnType<typeof fn>, name: string): AbiValue[] {
  if (item.kind !== 'tuple') return unknownCall('a malformed hub call');
  const [to, value, data] = item.items;
  if (!eq(addressOf(to), target) || uintOf(value) !== 0n) unknownCall('a bridge call on another contract');
  return decodeOr(what, from0xHex(bytesOf(data)), `a bridge call other than ${name}`);
}

/**
 * The hub calls of Sodax's USDC bridge, as `buildBridgeData` encodes them with no partner fee:
 * `[approve(vault, amount) on srcHub, deposit(srcHub, amount) on vault, withdraw(dstHub, w) on vault,
 * transfer(dstHub, recipient, delivered, 0x) on the hub asset manager]`, where w = amount × 10^(18−srcDecimals) and
 * delivered = w / 10^(18−dstDecimals), exact (an amount that doesn't convert to whole units of the destination's
 * decimals is not read, so no dust is left behind). The source is the deposited asset's hub asset, a vault member on
 * the deposit's own network; the destination is the member the withdrawal names, which must be a member on another
 * network the caller lists. Every target, spender and amount is exact, so the calls spend exactly the deposit. The
 * deposit's spoke `to` has already been checked (hubCalls).
 */
function checkBridgeCalls(items: readonly AbiValue[], hubAsset: string, amount: bigint, receivers: SodaxReceivers | undefined, listing: SodaxAssetListing, source: SodaxNetwork, bridgeFee?: 'read'): SodaxBridge {
  // The source is the deposit's own network's member (a spoke member: the entry points have already required the
  // listing to have that network, so for EVM and Stellar this is the listed member it always was; Sui as a source
  // or Solana as a source doesn't need the receivers to name it), in a vault the caller reads (bridgeVaultsOf). That
  // member's vault is the only one the four calls may name.
  const vaults = bridgeVaultsOf(listing);
  const vault = vaults.find((v) => v.members.some((m) => eq(m.hubAsset, hubAsset) && m.network === source.id));
  const member = vault?.members.find((m) => eq(m.hubAsset, hubAsset) && m.network === source.id);
  if (!vault || !member) return unknownCall(otherAsset(vaults));
  if (!receivers) return unknownCall('a bridge whose recipient can’t be checked');
  if (amount <= 0n) return unknownCall('a bridge of nothing');
  const read = checkBridgeVaultCalls(items, { hubAsset: member.hubAsset, decimals: member.decimals, network: member.network, vault }, amount, receivers, listing, bridgeFee);
  return { symbol: read.symbol, amount: read.amount, fromChain: source.name, toChain: read.toChain, recipient: read.recipient, ...(read.fee ? { fee: read.fee } : {}) };
}

/**
 * The source of a bridge's vault calls: a vault member's hub asset (or, from Sonic, the vault's member there), its
 * decimals, its network's id, and its vault's row, which every call is bound to.
 */
interface BridgeSource {
  readonly hubAsset: string;
  readonly decimals: number;
  readonly network: string;
  readonly vault: SodaxBridgeVault;
}

/**
 * The four calls of the bridge from `src` (checkBridgeCalls's, in its order, with the same words):
 * `[approve(vault, amount) on src, deposit(src, amount) on vault, withdraw(dstHub, w) on vault, transfer(dstHub,
 * recipient, delivered, 0x) on the hub asset manager]`, where the vault is the source's own (`src.vault`: the sodaUSDC
 * or the sodaUSDT vault) in all three places and the destination is a member of that same vault, on a network the
 * caller lists (listedNetworks) other than the source's, delivered to the user's own wallet there (ownRecipient). Any
 * spoke member of the vault may be the destination (Base to Arbitrum directly, as Sonic to Base). Throws Unread for
 * anything else, a call naming the other vault or the other vault's members included. The caller has already pinned
 * the source and the amount (above 0) and required the receivers. With `bridgeFee: 'read'`, also exactly one partner fee
 * between the deposit and the withdrawal (SodaxBridgeFee), which every later amount is then exactly the rest of.
 */
function checkBridgeVaultCalls(items: readonly AbiValue[], src: BridgeSource, amount: bigint, receivers: SodaxReceivers, listing: SodaxAssetListing, bridgeFee?: 'read'): Omit<SodaxBridge, 'fromChain'> {
  // Exactly the four calls (five with a fee), whatever the caller has counted.
  const feeCall = bridgeFee === 'read' && items.length === 5 ? items[2] : undefined;
  if (items.length !== 4 && !feeCall) unknownCall('Sodax hub calls of an unexpected shape');
  const b = { vault: src.vault.vault, hubAssetManager: SODAX.bridge.hubAssetManager };
  const listed = listedNetworks(listing, receivers);
  // The destination is a member of the source's own vault on a listed network whose token there the listing lists (by
  // its hub asset): a network listed without that token is no destination of this vault's bridge.
  const destinations = src.vault.members.filter((m) => {
    const to = listed.find((n) => n.id === m.network);
    return to !== undefined && outputAsset(listing, to, m.hubAsset) !== undefined;
  });

  const [approveCall, depositCall, withdrawCall, transferCall] = items.filter((c) => c !== feeCall) as [AbiValue, AbiValue, AbiValue, AbiValue];
  const approve = bridgeCall(approveCall, src.hubAsset, ERC20_APPROVE, 'approve');
  if (!eq(addressOf(approve[0]), b.vault) || uintOf(approve[1]) !== amount) unknownCall('a bridge approval that differs from the deposit');

  const deposit = bridgeCall(depositCall, b.vault, VAULT_DEPOSIT, 'deposit');
  if (!eq(addressOf(deposit[0]), src.hubAsset) || uintOf(deposit[1]) !== amount) unknownCall('a bridge deposit that differs from the deposit');

  const withdraw = bridgeCall(withdrawCall, b.vault, VAULT_WITHDRAW, 'withdraw');
  const srcUnit = 10n ** BigInt(18 - src.decimals);
  const fee = feeCall ? bridgeFeeEntry(feeCall, b.vault, amount * srcUnit) : undefined;
  const withdrawn = amount * srcUnit - (fee?.amount ?? 0n);
  const feeRead = (delivered: bigint) => (fee ? { fee: { amount: (fee.amount + srcUnit - 1n) / srcUnit, receiver: fee.receiver, delivered } } : {});
  const withdrawAsset = addressOf(withdraw[0]);
  // Sonic itself: only for a listing whose `hub` member lists the vault's member there (sonicBridgeDelivery);
  // otherwise a withdrawal of it matches no member below, as before.
  if (deliversOnSonic(listing, src, withdrawAsset)) {
    const read = sonicBridgeDelivery(withdraw, transferCall, withdrawn, src, amount, receivers, fee !== undefined);
    return { ...read.bridge, ...feeRead(read.delivered) };
  }
  // Another listed member, on another network: a bridge back to the source's own network is not read.
  const dst = destinations.find((m) => m.network !== src.network && eq(m.hubAsset, withdrawAsset));
  if (!dst || uintOf(withdraw[1]) !== withdrawn) return unknownCall('a bridge withdrawal that differs from the deposit');

  const transfer = bridgeCall(transferCall, b.hubAssetManager, SODAX_SPOKE_TRANSFER, 'transfer');
  if (!eq(addressOf(transfer[0]), dst.hubAsset)) unknownCall('a bridge delivering another asset');
  const delivered = uintOf(transfer[2]);
  // Exact in both directions: no rounding either way, so a 7-decimal Stellar amount with dust is not read.
  if (!deliversAll(delivered, dst.decimals, withdrawn, fee !== undefined)) unknownCall('a bridge delivering a different amount');
  if (from0xHex(bytesOf(transfer[3])).length !== 0) unknownCall('a bridge transfer carrying data');

  const to = networkOf(dst);
  return { symbol: src.vault.symbol, amount: decimalAmount(amount, src.decimals), toChain: to.name, recipient: ownRecipient(bytesOf(transfer[1]), to.kind, receivers), ...feeRead(delivered) };
}

// ---- shared with the reader of a bridge that starts on Sonic (sodax-sonic-bridge.ts) ----

// Core-internal: no package entry exports these (test/sodax-sonic-bridge.test.ts checks), so nothing outside core can
// run the bridge's vault calls without a reader's own contract, network and source checks before them.
export {
  addressOf as bridgeAddressOf,
  bridgeVaultsOf,
  otherAsset as bridgeOtherAsset,
  bytesOf as bridgeBytesOf,
  checkBridgeVaultCalls,
  decodeOr as bridgeDecodeOr,
  reading as bridgeReading,
  tokenOf as bridgeTokenOf,
  uintOf as bridgeUintOf,
  unknownCall as bridgeUnknownCall,
  wrongDestination as bridgeWrongDestination,
};

/** The first 12 bytes of an SCV_ADDRESS holding an ed25519 account: type 18, account, public key. */
const STELLAR_RECIPIENT_PREFIX = '0x000000120000000000000000';

/** How far ahead a swap's deadline may be, in seconds: Sodax's SDK defaults to 5 minutes and Hana's sample uses 10. */
const SWAP_DEADLINE_LIMIT_SECONDS = 3_600;

/** The init-code hash of the CREATE3 proxy the factory deploys through (`67363d3d37363d34f03d5260086018f3`). */
export const CREATE3_PROXY_INITCODE_HASH = '0x21c35dbe1b344a2488cf3321d6ce542f8e9f305544ff09e4993a62319a497c1f';

/**
 * The address Sodax's factory answers from `getDeployedAddress(relayChainId, user)` (read from its UUPS implementation
 * on Sonic, 2026-11-09, and pinned to the factory's own answers by test/mainnet-demo.test.ts):
 * salt = keccak256(factory ‖ relayChainId as a 32-byte word ‖ user), proxy = the CREATE2 address of the CREATE3 proxy
 * under that salt, wallet = the address that proxy's first CREATE gives. Offline, so a signature needs no new network
 * read. An upgrade of the factory that changes this makes every Sodax deposit unread (fail closed) until it's reviewed.
 */
export function sodaxHubWallet(relayChainId: number, user: Uint8Array): string {
  const factory = from0xHex(SODAX.hubWalletFactory);
  const chainWord = new Uint8Array(32);
  new DataView(chainWord.buffer).setBigUint64(24, BigInt(relayChainId));
  const salt = keccak_256(concatBytes(factory, chainWord, user));
  const proxy = keccak_256(concatBytes(Uint8Array.of(0xff), factory, salt, from0xHex(CREATE3_PROXY_INITCODE_HASH))).subarray(12);
  return checksumEvmAddress(keccak_256(concatBytes(Uint8Array.of(0xd6, 0x94), proxy, Uint8Array.of(0x01))).subarray(12));
}

/**
 * `address` as Sodax's `encodeAddress` gives it for a Sodax network: 20 bytes on EVM, SCV_ADDRESS XDR on Stellar, the
 * address's 32 bytes on Sui (parsed strictly: "0x" and 64 hex characters) and on Solana (the public key, base58, parsed
 * strictly).
 */
function encodedSodaxAddress(chain: SodaxSpokeChain, address: string): Uint8Array {
  if (chain === 'stellar') return concatBytes(from0xHex(STELLAR_RECIPIENT_PREFIX), decodeStrKey(STRKEY_VERSION.ed25519PublicKey, address));
  if (chain === 'sui') return parseSuiAddress(address);
  if (chain === 'solana') return parseSolanaAddress(address);
  const user = from0xHex(address);
  if (user.length !== 20) throw new Error('EVM address must be 20 bytes');
  return user;
}

/**
 * The hub wallet of `address` on the Sodax network `network` (its id, sodax-networks.ts), with the address encoded as
 * Sodax's `encodeAddress` does: derived from that network's own relay id, so the same EVM address has a different hub
 * wallet on each EVM network. Throws for a network Sodax doesn't have.
 */
export function sodaxHubWalletOf(network: SodaxNetworkId, address: string): string {
  const n = sodaxNetworkById(network);
  if (!n) throw new Error('not a Sodax network');
  return sodaxHubWallet(n.relayChainId, encodedSodaxAddress(n.kind, address));
}

/** A deposit's spoke `to` must be exactly the signing address's own hub wallet: the funds are delivered there first. */
function checkSpokeHubWallet(spoke: SodaxSpokeDeposit): void {
  const to = from0xHex(spoke.to.startsWith('0x') ? spoke.to : `0x${spoke.to}`);
  if (to.length !== 20) wrongDestination('a Sodax deposit to a hub wallet of the wrong length');
  if (!eq(`0x${toHex(to)}`, sodaxHubWalletOf(spoke.network.id, spoke.signer))) wrongDestination('a Sodax deposit to a hub wallet that isn’t yours');
}

/**
 * The destination-network address a bridge's or swap's recipient bytes canonically encode, bound to the user's own
 * wallet: on every EVM network the user's one EVM address, on Stellar their Stellar account, on Solana and Sui the
 * session's own Solana or Sui address (exactly 32 bytes, as Sodax's `encodeAddress` gives them; with no such address in
 * the session, no recipient there is the user's).
 */
function ownRecipient(hex: string, kind: SodaxDestinationChain, receivers: SodaxReceivers): string {
  if (kind === 'solana' || kind === 'sui') {
    const bytes = from0xHex(hex);
    if (bytes.length !== 32) return wrongDestination('a recipient of the wrong length');
    if (receivers !== 'shown') {
      const own = kind === 'solana' ? receivers.wallets.solana : receivers.wallets.sui;
      // The session's own address, parsed strictly: a second spelling, or none, matches nothing.
      if (own === undefined || !sameBytes(own, kind, bytes)) wrongDestination('a recipient that isn’t yours');
    }
    return kind === 'solana' ? solanaAddress(bytes) : `0x${toHex(bytes)}`;
  }
  if (kind === 'evm') {
    const bytes = from0xHex(hex);
    if (bytes.length !== 20) return wrongDestination('a recipient of the wrong length');
    // 'shown' reads the recipient without binding it: not a check (SodaxReceivers).
    if (receivers !== 'shown' && !eq(hex, receivers.wallets.evm)) wrongDestination('a recipient that isn’t yours');
    return checksumEvmAddress(bytes);
  }
  if (from0xHex(hex).length !== 44 || !hex.startsWith(STELLAR_RECIPIENT_PREFIX)) return wrongDestination('a recipient of the wrong form');
  if (receivers !== 'shown' && hex !== `${STELLAR_RECIPIENT_PREFIX}${toHex(decodeStrKey(STRKEY_VERSION.ed25519PublicKey, receivers.wallets.stellar))}`) wrongDestination('a recipient that isn’t yours');
  return encodeStrKey(STRKEY_VERSION.ed25519PublicKey, from0xHex(`0x${hex.slice(STELLAR_RECIPIENT_PREFIX.length)}`));
}

/** Whether `address` (a Solana or Sui address, strictly parsed) is exactly `bytes`; false for one that doesn't parse. */
function sameBytes(address: string, kind: 'solana' | 'sui', bytes: Uint8Array): boolean {
  try {
    return toHex(kind === 'solana' ? parseSolanaAddress(address) : parseSuiAddress(address)) === toHex(bytes);
  } catch {
    return false;
  }
}

/** `amount` in the asset's whole units: no trailing zeros ("1", "0.25"). */
function decimalAmount(amount: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const fraction = (amount % scale).toString().padStart(decimals, '0').replace(/0+$/u, '');
  return fraction ? `${amount / scale}.${fraction}` : `${amount / scale}`;
}

/** The read deposit, from its spoke facts and what its hub calls do. */
function depositReading<A extends SodaxListedAsset>(facts: SodaxDepositFacts<A>, route: SodaxRoute | null): SodaxDepositReading<A> {
  if (!route) return { kind: 'deposit', ...facts };
  return 'bridge' in route ? { kind: 'bridge', ...facts, bridge: route.bridge } : { kind: 'swap', ...facts, swap: route.swap };
}

// ---- EVM ----

/**
 * An EVM transaction to Sodax's spoke asset manager: `not_sodax` unless `chainId` is a chain Sodax's asset manager is
 * pinned on and `tx.to` is exactly it. Then `transfer(token, to, amount, data)`, a deposit of native ETH
 * (value == amount) or of a listed token, then its hub calls. A token deposit's `value` is returned
 * (`extraNativeValue`), not refused: it is sent to the asset manager as well, and the caller counts it.
 */
export function readSodaxEvmDeposit<A extends SodaxListedAsset>(tx: DecodedEvmTx, chainId: number, signer: string, options: SodaxReadOptions<A>): SodaxDepositReading<A> {
  // The network by its chain id, then its own asset manager: one address on several networks is each network's own.
  const network = sodaxEvmNetwork(chainId);
  if (!network || tx.to === null || !eq(tx.to, network.assetManager)) return { kind: 'not_sodax' };
  return reading(() => {
    const { asset, native, amount, extraNativeValue, to, data } = evmDepositSpend(tx, chainId, options.listing);
    const route = hubCalls(data, asset.sodaxHubAsset, amount, options.listing, options.receivers, { network, to, signer, nowMs: options.nowMs }, options.fees, options.bridgeFee);
    return depositReading({ chain: 'evm', asset, native, amount, hubWallet: sodaxHubWalletOf(network.id, signer), extraNativeValue, maxFee: tx.maxFeeWei }, route);
  });
}

/**
 * What an EVM deposit (`transfer(token, to, amount, data)` on the asset manager) takes from the signer, and its `to` and
 * `data` unread. The caller has checked the contract and the network. Throws Unread when the asset or the amount can't
 * be read.
 */
function evmDepositSpend<A extends SodaxListedAsset>(tx: DecodedEvmTx, chainId: number, listing: SodaxAssetListing<A, A>): { asset: A; native: boolean; token: string; amount: bigint; extraNativeValue: bigint; to: string; data: string } {
  const chain = listing.evm[chainId] ?? unknownCall('a Sodax deposit on a chain Journear doesn’t list');
  if (tx.selector !== SODAX_SPOKE_TRANSFER.selector) unknownCall('a Sodax call other than a deposit');
  const [token, spokeTo, amountV, hubData] = decodeOr(SODAX_SPOKE_TRANSFER, from0xHex(tx.data), 'a Sodax deposit that doesn’t decode');
  const amount = uintOf(amountV);
  const tokenAddress = addressOf(token);
  const native = eq(tokenAddress, ZERO_ADDRESS);
  if (native && tx.value !== amount) unknownCall('a native deposit whose value differs from its amount');
  const asset = native ? chain.native : tokenOf(chain.tokens, tokenAddress);
  return { asset, native, token: tokenAddress, amount, extraNativeValue: native ? 0n : tx.value, to: bytesOf(spokeTo), data: bytesOf(hubData) };
}

function tokenOf<A>(tokens: Readonly<Record<string, A>>, address: string): A {
  const hit = Object.entries(tokens).find(([a]) => eq(a, address));
  return hit ? hit[1] : unlisted(`the token ${address}`);
}

// ---- Stellar ----

const sameScVal = (a: StellarScVal, b: StellarScVal): boolean => JSON.stringify(a) === JSON.stringify(b);
const sameCall = (a: StellarContractCall, b: StellarContractCall): boolean =>
  a.contract === b.contract && a.function === b.function && a.args.length === b.args.length && a.args.every((x, i) => sameScVal(x, b.args[i]!));

const scAddress = (v: StellarScVal | undefined, kind: 'account' | 'contract'): string =>
  v && v.type === 'address' && v.addressType === kind ? v.address : unknownCall('a malformed contract argument');
const scAmount = (v: StellarScVal | undefined, type: 'u128' | 'i128'): bigint => {
  if (!v || v.type !== type || !/^\d{1,40}$/u.test(v.value)) return unknownCall('a malformed contract amount');
  return BigInt(v.value);
};
const scBytes = (v: StellarScVal | undefined): string => (v && v.type === 'bytes' ? v.hex : unknownCall('a malformed contract argument'));

function stellarAssetByContract<A>(listing: { readonly native: A & { readonly assetContract: string }; readonly assets: Readonly<Record<string, A & { readonly assetContract: string }>> }, contract: string): A {
  if (contract === listing.native.assetContract) return listing.native;
  const hit = Object.values(listing.assets).find((a) => a.assetContract === contract);
  return hit ?? unlisted(`the token contract ${contract}`);
}

/**
 * Operation `index` of a Stellar transaction, as a Sodax deposit: `not_sodax` unless the network is the one Sodax's
 * Stellar asset manager is pinned on and the operation invokes exactly that contract. Then
 * `transfer(from, token, amount: u128, to: bytes, data: bytes)` on the asset manager, from the signing account, of a
 * listed token; its hub calls; and every auth entry for exactly that call, with at most the token's own
 * `transfer(from, assetManager, amount: i128)` under it. The
 * envelope (a fee bump) and the other operations are the caller's to read (readSodaxDeposit refuses both).
 */
export function readSodaxStellarDeposit<A extends SodaxListedAsset>(tx: StellarTransaction, networkPassphrase: string, index: number, signer: string, options: SodaxReadOptions<A>): SodaxDepositReading<A> {
  const network = STELLAR_NETWORK;
  const assetManager = network.assetManager;
  const op = tx.operations[index];
  if (networkPassphrase !== network.networkPassphrase || !op || op.type !== 'invokeHostFunction' || op.hostFunction.type !== 'invokeContract' || op.hostFunction.contract !== assetManager) return { kind: 'not_sodax' };
  const call = op.hostFunction as StellarContractCall;
  const auth = op.auth;
  return reading(() => {
    const { asset: token, contract: tokenContract, amount, to, data } = stellarDepositSpend(call, signer, options.listing);
    const route = hubCalls(data, token.sodaxHubAsset, amount, options.listing, options.receivers, { network, to, signer, nowMs: options.nowMs }, options.fees, options.bridgeFee);
    checkDepositAuth(auth, call, tokenContract, signer, assetManager, amount);
    if (!/^\d{1,20}$/u.test(tx.fee)) unknownCall('a malformed amount');
    return depositReading({ chain: 'stellar', asset: token, native: tokenContract === options.listing.stellar.native.assetContract, amount, hubWallet: sodaxHubWalletOf(network.id, signer), extraNativeValue: 0n, maxFee: BigInt(tx.fee) }, route);
  });
}

/** What a Stellar deposit takes from the signer, and its `to` and `data` unread (evmDepositSpend's twin). */
function stellarDepositSpend<A extends SodaxListedAsset>(call: StellarContractCall, signer: string, listing: SodaxAssetListing<A, A>): { asset: A; contract: string; amount: bigint; to: string; data: string } {
  if (call.function !== 'transfer' || call.args.length !== 5) unknownCall('a Sodax call other than a deposit');
  if (scAddress(call.args[0], 'account') !== signer) unknownCall('a Sodax deposit from another account');
  const contract = scAddress(call.args[1], 'contract');
  const asset = stellarAssetByContract(listing.stellar, contract);
  return { asset, contract, amount: scAmount(call.args[2], 'u128'), data: scBytes(call.args[4]), to: scBytes(call.args[3]) };
}

/** Every auth entry is the signer's, for exactly this deposit and at most its own token transfer: nothing more can move. */
function checkDepositAuth(auth: Extract<StellarTransaction['operations'][number], { type: 'invokeHostFunction' }>['auth'], call: StellarContractCall, tokenContract: string, signer: string, assetManager: string, amount: bigint): void {
  if (auth.length === 0) unknownCall('a Sodax deposit without its authorization');
  for (const entry of auth) {
    if (entry.credentials.type === 'address' && entry.credentials.address !== signer) unknownCall('an authorization for another account');
    checkInvocation(entry.rootInvocation, call, tokenContract, signer, assetManager, amount);
  }
}

function checkInvocation(root: StellarInvocation, call: StellarContractCall, tokenContract: string, from: string, assetManager: string, amount: bigint): void {
  const fnc = root.function;
  if (fnc.type !== 'contractFn' || !sameCall(fnc, call)) unknownCall('an authorization for another call');
  if (root.subInvocations.length > 1) unknownCall('an authorization for more calls');
  for (const sub of root.subInvocations) {
    const f = sub.function;
    if (f.type !== 'contractFn' || f.contract !== tokenContract || f.function !== 'transfer' || f.args.length !== 3 || sub.subInvocations.length !== 0) {
      unknownCall('an authorization for another call');
    }
    const c = f as StellarContractCall;
    if (scAddress(c.args[0], 'account') !== from || scAddress(c.args[1], 'contract') !== assetManager || scAmount(c.args[2], 'i128') !== amount) {
      unknownCall('a token authorization that differs from the deposit');
    }
  }
}

// ---- Sui ----

/** The coin type of Sui's own coin, as a deposit's type argument carries it (the full address form). */
const SUI_COIN_TYPE = `0x${'0'.repeat(63)}2::sui::SUI`;

/** Options for a Sui deposit: the listing's Sui entries (`S`) are what the reading returns. */
export interface SodaxSuiReadOptions<S extends SodaxListedAsset = SodaxListedAsset> extends Omit<SodaxReadOptions, 'listing'> {
  readonly listing: SodaxAssetListing<SodaxListedAsset, S>;
  /**
   * A whole coin's amount, bound to the coins it was read for: only from both mainnet providers, for the exact coin
   * versions and digests the transaction names. Never from a request or its hub calls (they are attacker-chosen, so
   * this amount is their only bound). Used only when `coins` is exactly the deposit's coins (id, version and digest, in
   * order); otherwise the deposit is refused, never read with an amount for other coins.
   */
  readonly wholeCoin?: SodaxSuiWholeCoinAmount;
}

/** What a caller read of a whole-coin deposit's coins (SodaxSuiReadOptions.wholeCoin): the coins, and their total. */
export interface SodaxSuiWholeCoinAmount {
  /** The coins read, in the deposit's order (SodaxSuiWholeCoin.coins). */
  readonly coins: readonly SuiObjectRef[];
  /** Their balances' sum, in the coin's smallest unit. */
  readonly amount: bigint;
}

/** Whether `read` names exactly the coins `coins` (each id, version and digest, in order, and no more or fewer). */
function sameCoins(read: readonly SuiObjectRef[], coins: readonly SuiObjectRef[]): boolean {
  return Array.isArray(read) && read.length === coins.length && coins.every((c, i) => read[i]?.objectId === c.objectId && read[i]?.version === c.version && read[i]?.digest === c.digest);
}

/**
 * A Sui deposit that hands Sodax a whole coin (Sodax's SDK does when the user's coins add up to exactly the amount):
 * the amount is the coins' balance, which is not in the signed bytes. Everything the bytes hold has been checked (the
 * package, the shape, the asset, the two objects, `to` as the signer's own hub wallet, `data` as one canonical
 * `vector<u8>`), but the hub calls, which are bound to the amount, are not read, and no amount is guessed. The vault
 * reads the coins' balances at the versions and digests named here from both mainnet providers and reads the deposit
 * again with them (SodaxSuiReadOptions.wholeCoin, bound to exactly these coins).
 */
export interface SodaxSuiWholeCoin<S extends SodaxListedAsset = SodaxListedAsset> {
  /**
   * Not a reading of the deposit: a caller must treat it as refused (no approval, no signing) until the deposit is read
   * again with the coins' amount and reads as a swap or a bridge.
   */
  readonly kind: 'whole_coin';
  readonly chain: 'sui';
  readonly asset: S;
  readonly native: false;
  /** The coins the deposit spends whole, the merge's destination first (each named at its version and digest). */
  readonly coins: readonly SuiObjectRef[];
  readonly hubWallet: string;
  readonly extraNativeValue: 0n;
  readonly maxFee: bigint;
  /** The deposit's hub calls (`data`), unread, as hex with `0x`. */
  readonly data: string;
}

/** What a Sui transaction does with Sodax: a deposit reading, or a whole-coin deposit whose amount isn't in the bytes. */
export type SodaxSuiDepositReading<S extends SodaxListedAsset = SodaxListedAsset> = SodaxDepositReading<S> | SodaxSuiWholeCoin<S>;

/** The words for a pure input that isn't one canonical BCS `vector<u8>` (suiPureBytes's refusals, as this reader's). */
const PURE_BYTES_WHY: Readonly<Record<SuiPureBytesRefusal, string>> = Object.freeze({
  length_not_canonical: 'bytes whose length isn’t written in its one canonical form',
  length_past_end: 'bytes whose length runs past their end',
  bytes_after_end: 'bytes with more after their end',
});

/** A pure input read as one canonical `vector<u8>`, or `unknown_call` naming what it is and why it isn't one. */
function pureVector(input: SuiCallArg, what: string): Uint8Array {
  if (input.kind !== 'Pure') return unknownCall(`a Sodax deposit whose ${what} isn’t plain bytes`);
  const r = suiPureBytes(input.bytes);
  if (!r.ok) return unknownCall(`a Sodax deposit whose ${what} has ${PURE_BYTES_WHY[r.reason]}`);
  return r.bytes;
}

/** The input an argument names, which must be an `Input` (not the gas coin or a command's result). */
const inputIndex = (a: SuiArgument | undefined, tx: SuiTransactionData): number =>
  a && a.kind === 'Input' && a.index < tx.inputs.length ? a.index : unknownCall('a Sodax deposit of an unexpected shape');

/** A shared object the deposit must pass, exactly: the pinned id, initial shared version and `&mut` access. */
function checkSharedObject(input: SuiCallArg, pinned: { readonly objectId: string; readonly initialSharedVersion: bigint }, what: string): void {
  // `mutable === true` only: Immutable and NonExclusiveWrite both read as not mutable, and neither is accepted.
  if (input.kind !== 'SharedObject' || input.objectId !== pinned.objectId || input.initialSharedVersion !== pinned.initialSharedVersion || input.mutable !== true) {
    unknownCall(`a Sodax deposit through another ${what}`);
  }
}

/**
 * A Sui transaction as a Sodax deposit on Sui mainnet, read from the signed bytes
 * alone. `not_sodax` unless `chainIdentifier` is Sui mainnet's and some command is a Move call into the one reviewed
 * package (sodax-networks.ts: an earlier or later version of Sodax's package, or the same bytes said to be another
 * network, is not Sodax's: the plain and token rules then refuse it as today). Then, in order:
 * - the listing has Sui; the sender is `signer` (strictly parsed) and pays its own gas (no sponsor), at most
 *   SUI_MAX_GAS_COINS gas entries, each once, and an expiration that names a chain names mainnet;
 * - exactly one of three command lists, every input used exactly once and nothing else (no transfer, vector, publish,
 *   upgrade or second call): SUI, `SplitCoins(GasCoin, [amount])` then the call; a token, an optional
 *   `MergeCoins(coin 0, [coin 1 … k])`, `SplitCoins(coin 0, [amount])` then the call; a whole coin, the optional merge
 *   then the call on `coin 0` itself. The call is `asset_manager::transfer<T>(config, connection, coin, to, data)`, its
 *   coin exactly the split's one result (`Result(i)` or `NestedResult(i, 0)`) or, whole, `coin 0`;
 * - T is exactly one struct type with no type parameters: `0x2::sui::SUI` in the SUI shape only, a listed coin type in
 *   a token shape only (not listed: `unlisted_asset`); the amount one pure u64 above 0;
 * - the Config and the connection State exactly the pinned shared objects, passed mutable;
 * - `to` one canonical `vector<u8>` of 20 bytes, the signer's own hub wallet for relay id 21; `data` one canonical
 *   `vector<u8>`, read by the shared hub-call rules (an EVM or Stellar deposit's own).
 * A whole coin is `whole_coin` until a caller supplies its checked amount for exactly its coins (`wholeCoin`); a split
 * always uses its own bytes (an option given for one is ignored).
 * Never throws.
 */
export function readSodaxSuiDeposit<S extends SodaxListedAsset>(tx: SuiTransactionData, chainIdentifier: string, signer: string, options: SodaxSuiReadOptions<S>): SodaxSuiDepositReading<S> {
  const network = SUI_NETWORK;
  const pinned = network.assetManager;
  return reading((): SodaxSuiDepositReading<S> => {
    if (chainIdentifier !== network.chainIdentifier || !tx.commands.some((c) => c.kind === 'MoveCall' && c.package === pinned.package)) return { kind: 'not_sodax' };
    const listing = Object.hasOwn(options.listing, 'sui') ? options.listing.sui : undefined;
    if (!listing) return unknownCall('a Sodax deposit on a chain Journear doesn’t list');
    // The signer, and who pays: the sender is the session's own address and the only signer (no sponsor).
    if (tx.sender !== `0x${toHex(parseSuiAddress(signer))}`) unknownCall('a Sodax deposit from another account');
    if (tx.gas.owner !== tx.sender) unknownCall('a Sodax deposit whose network fee someone else pays');
    const payment = tx.gas.payment;
    if (payment.length > SUI_MAX_GAS_COINS || new Set(payment.map((r) => r.objectId)).size !== payment.length) unknownCall('a Sodax deposit with unexpected network fee coins');
    if ((tx.expiration.kind === 'ValidDuring' || tx.expiration.kind === 'Validity') && tx.expiration.chain !== network.chainIdentifier) unknownCall('a Sodax deposit for another network');

    // The shape: the call last, after a split (SUI or a token) or a merge alone or nothing (a whole coin).
    const call = tx.commands.at(-1);
    if (!call || call.kind !== 'MoveCall' || call.package !== pinned.package) return unknownCall('a Sodax deposit of an unexpected shape');
    if (call.module !== pinned.module || call.function !== pinned.function) unknownCall('a Sodax call other than a deposit');
    if (call.arguments.length !== 5) unknownCall('a Sodax deposit of an unexpected shape');
    const before = tx.commands.slice(0, -1);
    const used = new Array<number>(tx.inputs.length).fill(0);
    const use = (a: SuiArgument | undefined): number => {
      const i = inputIndex(a, tx);
      used[i] = (used[i] ?? 0) + 1;
      return i;
    };
    const merge = before[0]?.kind === 'MergeCoins' ? before[0] : undefined;
    const split = before.at(-1)?.kind === 'SplitCoins' ? (before.at(-1) as Extract<SuiTransactionData['commands'][number], { kind: 'SplitCoins' }>) : undefined;
    if (before.length !== (merge ? 1 : 0) + (split ? 1 : 0) || before.length > 2) unknownCall('a Sodax deposit of an unexpected shape');
    const native = split !== undefined && split.coin.kind === 'GasCoin';
    if (native && merge) unknownCall('a Sodax deposit of an unexpected shape');
    // The coins: owned objects, the merge's destination (coin 0) first; never the gas coin, never a gas payment coin.
    // Coin 0 is named again by the split, or by the call when whole: that is the one input used twice by design.
    const coinInputs: number[] = [];
    if (merge) {
      if (merge.sources.length === 0) unknownCall('a Sodax deposit of an unexpected shape');
      coinInputs.push(use(merge.destination), ...merge.sources.map(use));
    }
    const coin0 = (a: SuiArgument | undefined): void => {
      if (!merge) coinInputs.push(use(a));
      else if (inputIndex(a, tx) !== coinInputs[0]) unknownCall('a Sodax deposit of an unexpected shape');
    };
    let amount: bigint | undefined;
    if (split) {
      if (split.amounts.length !== 1) unknownCall('a Sodax deposit of an unexpected shape');
      if (!native) coin0(split.coin);
      const a = tx.inputs[use(split.amounts[0])] as SuiCallArg;
      if (a.kind !== 'Pure' || a.bytes.length !== 8) return unknownCall('a Sodax deposit whose amount isn’t one number');
      amount = new DataView(a.bytes.buffer, a.bytes.byteOffset, 8).getBigUint64(0, true);
      if (amount === 0n) unknownCall('a Sodax deposit of nothing');
      // The call's coin is exactly the split's one result.
      const splitAt = before.length - 1;
      const coin = call.arguments[2] as SuiArgument;
      if (!((coin.kind === 'Result' && coin.index === splitAt) || (coin.kind === 'NestedResult' && coin.index === splitAt && coin.result === 0))) unknownCall('a Sodax deposit of an unexpected shape');
    } else coin0(call.arguments[2]);
    const gasIds = new Set(payment.map((r) => r.objectId));
    const coins = coinInputs.map((i) => {
      const c = tx.inputs[i] as SuiCallArg;
      if (c.kind !== 'ImmOrOwnedObject' || gasIds.has(c.ref.objectId) || isSuiCoinReservation(c.ref)) return unknownCall('a Sodax deposit of a coin that isn’t an object of its own');
      return c.ref;
    });
    // Two inputs naming one object would let the reading report a coin twice; the network refuses it, and so do we.
    if (new Set(coins.map((r) => r.objectId)).size !== coins.length) unknownCall('a Sodax deposit of a coin that isn’t an object of its own');
    if (native && (payment.length === 0 || payment.some(isSuiCoinReservation))) unknownCall('a Sodax deposit of SUI with no coin to pay it from');
    const configAt = use(call.arguments[0]);
    const connectionAt = use(call.arguments[1]);
    const toAt = use(call.arguments[3]);
    const dataAt = use(call.arguments[4]);
    // Every input exactly once: nothing unused, nothing taken twice.
    if (!used.every((n) => n === 1)) unknownCall('a Sodax deposit with inputs it doesn’t use, or uses twice');

    // The asset: one struct type with no type parameters, compared whole with the listing's coin types.
    if (call.typeArguments.length !== 1) unknownCall('a Sodax deposit of an unexpected shape');
    const t = call.typeArguments[0]!;
    if (t.kind !== 'struct' || t.params.length !== 0) return unknownCall('a Sodax deposit of an unexpected coin');
    const coinType = `${t.address}::${t.module}::${t.name}`;
    if (native !== (coinType === SUI_COIN_TYPE)) unknownCall('a Sodax deposit of an unexpected coin');
    const asset: S = native ? listing.native : Object.hasOwn(listing.tokens, coinType) ? (listing.tokens[coinType] as S) : unlisted(`the coin ${coinType}`);

    // The two objects: so the deposit can't be pointed at a look-alike Config naming another hub.
    checkSharedObject(tx.inputs[configAt]!, network.config, 'Config');
    checkSharedObject(tx.inputs[connectionAt]!, network.connection, 'connection');

    // The destination: exactly 20 bytes, the signer's own hub wallet (before any hub call is read).
    const to = pureVector(tx.inputs[toAt]!, 'hub wallet');
    if (to.length !== 20) wrongDestination('a Sodax deposit to a hub wallet of the wrong length');
    const spoke: SodaxSpokeDeposit = { network, to: `0x${toHex(to)}`, signer, nowMs: options.nowMs };
    checkSpokeHubWallet(spoke);
    const data = `0x${toHex(pureVector(tx.inputs[dataAt]!, 'hub calls'))}`;
    const hubWallet = sodaxHubWalletOf(network.id, signer);
    if (amount === undefined && options.wholeCoin !== undefined) {
      // Bound to the coins: an amount read for any other coin (another id, version or digest) is never used.
      if (!sameCoins(options.wholeCoin.coins, coins)) return unknownCall('a Sodax deposit whose amount isn’t one number');
      amount = options.wholeCoin.amount;
      if (typeof amount !== 'bigint' || amount <= 0n || amount > 0xffff_ffff_ffff_ffffn) return unknownCall('a Sodax deposit whose amount isn’t one number');
    }
    if (amount === undefined) return Object.freeze({ kind: 'whole_coin', chain: 'sui', asset, native: false, coins: Object.freeze(coins), hubWallet, extraNativeValue: 0n, maxFee: tx.gas.budget, data });
    const route = hubCalls(data, asset.sodaxHubAsset, amount, options.listing, options.receivers, spoke, options.fees);
    return depositReading<S>({ chain: 'sui', asset, native, amount, hubWallet, extraNativeValue: 0n, maxFee: tx.gas.budget }, route);
  });
}

// ---- Solana ----

/** Options for a Solana deposit: the listing's Solana entries (`L`) are what the reading returns, and the details. */
export interface SodaxSolanaReadOptions<L extends SodaxListedAsset = SodaxListedAsset> extends Omit<SodaxReadOptions, 'listing'> {
  readonly listing: SodaxAssetListing<SodaxListedAsset, SodaxListedAsset, L>;
  /**
   * The details: the hub calls the app handed over with the transaction, whose keccak256 the deposit signs (the signed
   * bytes hold only that hash). Absent: the reading is `needs_data`.
   */
  readonly data?: Uint8Array;
}

/**
 * What the test run must see for a read Solana deposit, built from the checked accounts and the signed amount, `to`
 * and hash only (never from a caller's argument). Every address base58; bytes as `0x` hex.
 */
export interface SodaxSolanaExpected {
  /** The signer: the only signer, who pays, and the deposit's `from`. */
  readonly signer: string;
  /** Where the amount goes: the SOL vault, or the mint's token vault. */
  readonly vault: string;
  /** The signer's own classic token account for the mint (token deposits), or null for SOL. */
  readonly tokenAccount: string | null;
  /** The mint (token deposits), or null for SOL. */
  readonly mint: string | null;
  /** The connection program the asset manager calls (`send_message`). */
  readonly connection: string;
  /** The hub chain and the hub asset manager `send_message` must name. */
  readonly hubChainId: 146;
  readonly hubAssetManager: string;
  /** The message `send_message` must carry, exactly: RLP [token, from, to, amount, hash] (sodaxSolanaHubMessage). */
  readonly hubMessage: string;
}

/** A read Solana deposit's facts: the shared ones, and what the test run must see. */
export interface SodaxSolanaFacts {
  readonly solana: SodaxSolanaExpected;
}

/**
 * A Solana deposit whose details weren't handed over: everything the signed bytes hold has been checked (the
 * envelope, the fee, every account, the asset, `to` as the signer's own hub wallet), but the hub calls, of which the
 * bytes hold only the hash, are not read.
 */
export interface SodaxSolanaNeedsData<L extends SodaxListedAsset = SodaxListedAsset> {
  /** Not a reading of the deposit: a caller must treat it as refused (no approval, no signing). */
  readonly kind: 'needs_data';
  readonly chain: 'solana';
  readonly asset: L;
  readonly native: boolean;
  readonly amount: bigint;
  readonly hubWallet: string;
  readonly extraNativeValue: 0n;
  readonly maxFee: bigint;
  /** The hash the deposit signs, `0x` hex: what the details must hash to. */
  readonly hash: string;
}

/** What a Solana message does with Sodax: a deposit reading (with what the test run must see), or `needs_data`. */
export type SodaxSolanaDepositReading<L extends SodaxListedAsset = SodaxListedAsset> =
  | { readonly kind: 'not_sodax' }
  | SodaxUnread
  | (SodaxDepositFacts<L> & SodaxSolanaFacts & ({ readonly kind: 'deposit' } | { readonly kind: 'swap'; readonly swap: SodaxSwap } | { readonly kind: 'bridge'; readonly bridge: SodaxBridge }))
  | SodaxSolanaNeedsData<L>;

/** The words for a compute budget (`budget`) or a `transfer` the codec refuses: an unexpected shape unless named here. */
const solanaCodecWhy = (part: 'budget' | 'transfer', reason: SodaxSolanaCodecReason): string => {
  if (reason === 'limit_too_high') return 'a Sodax deposit asking for more compute than a transaction may';
  if (part === 'transfer' && reason === 'other_instruction') return 'a Sodax call other than a deposit';
  if (part === 'transfer' && reason === 'zero_amount') return 'a Sodax deposit of nothing';
  return 'a Sodax deposit of an unexpected shape';
};

const solanaBytes = (address: string): Uint8Array => base58.decode(address);

/**
 * Whether some instruction of `message` runs Sodax's pinned Solana asset manager: what readSodaxSolanaDeposit reads
 * (on Solana mainnet) rather than calling `not_sodax`, and so the only messages a deposit's details may travel beside.
 * It says nothing about whether the call is a deposit Journear signs.
 */
export function callsSodaxSolana(message: SolanaMessage): boolean {
  const assetManager = solanaBytes(SOLANA_NETWORK.assetManager.program);
  return message.instructions.some((ix) => {
    const p = message.accountKeys[ix.programIndex];
    return p !== undefined && bytesEqual(p, assetManager);
  });
}

// Plan piece M6b.
/**
 * A Solana message as a Sodax deposit on Solana mainnet (called only behind the opt-in `sodax` option of
 * solana/sodax-transaction.ts, and by the demo), read from the signed
 * message and the details handed over. `not_sodax` unless `genesisHash` is Solana mainnet's and some instruction's
 * program is exactly the pinned asset manager (the same bytes said to be another network are not Sodax's: the plain and
 * token rules then refuse them as today). Then, in order:
 * - the listing has Solana; no lookup table; exactly one signer, writable (none read-only), who is `signer` (strictly
 *   parsed) and so pays; exactly three instructions: the compute-unit limit, the price (solanaComputeBudget: at most
 *   the cluster's limit, no other compute-budget instruction, no precompile) and the asset manager's `transfer`
 *   (exactly 76 bytes, an amount above 0, lengths 20 and 32);
 * - each of the eleven accounts exactly the address pinned for its seat, compared per seat: the signer, the System
 *   program, the config, then either SOL's shape (the SOL vault, and the asset manager's own id in the three token
 *   seats) or a token's (the asset manager's id in the SOL vault's seat, the mint's pinned vault, the signer's own
 *   classic token account for the mint, the mint a listed one: else `unlisted_asset`), the authority, the connection
 *   program, the classic Token program, the connection's config;
 * - the message's keys exactly those accounts, the asset manager and the Compute Budget program, each once, and the
 *   writable ones exactly the signer, the config, the vault, the signer's token account (a token) and the
 *   connection's config: 4 of 10 keys for SOL, 5 of 12 for a token;
 * - `to` the signer's own hub wallet for relay id 1 (before the details are read);
 * - the details: absent, `needs_data`; present, keccak256 of them must be the signed hash (else `unknown_call`), and
 *   they are read by the shared hub-call rules (an EVM, Stellar or Sui deposit's own).
 * What leaves, as claimed: the amount of the asset and at most `maxFee` lamports (the base fee and the priority fee on
 * the limit asked for, exact bigint). The bytes don't bound what the programs may then move: the live test run does
 * (`solana` holds what it must see). Never throws.
 */
export function readSodaxSolanaDeposit<L extends SodaxListedAsset>(message: SolanaMessage, genesisHash: string, signer: string, options: SodaxSolanaReadOptions<L>): SodaxSolanaDepositReading<L> {
  const network = SOLANA_NETWORK;
  return reading((): SodaxSolanaDepositReading<L> => {
    const assetManager = solanaBytes(network.assetManager.program);
    if (genesisHash !== network.genesisHash || !callsSodaxSolana(message)) return { kind: 'not_sodax' };
    const listing = Object.hasOwn(options.listing, 'solana') ? options.listing.solana : undefined;
    if (!listing) return unknownCall('a Sodax deposit on a chain Journear doesn’t list');

    // The envelope: no lookup table, one signer who is the session's own address (and so pays), three instructions.
    const me = parseSolanaAddress(signer);
    const keys = message.accountKeys;
    if (message.lookupTables !== 0) unknownCall('a Sodax deposit that loads accounts from a lookup table');
    if (message.header.numRequiredSignatures !== 1 || message.header.numReadonlySigned !== 0 || keys.length === 0 || !bytesEqual(keys[0]!, me)) unknownCall('a Sodax deposit from another account');
    if (message.instructions.length !== 3) unknownCall('a Sodax deposit of an unexpected shape');
    const [limitIx, priceIx, transferIx] = message.instructions as [SolanaMessage['instructions'][number], SolanaMessage['instructions'][number], SolanaMessage['instructions'][number]];
    const computeBudget = solanaBytes(SOLANA_COMPUTE_BUDGET_PROGRAM);
    const programIs = (ix: SolanaMessage['instructions'][number], program: Uint8Array): boolean => { const p = keys[ix.programIndex]; return p !== undefined && bytesEqual(p, program); };
    if (!programIs(limitIx, computeBudget) || !programIs(priceIx, computeBudget) || !programIs(transferIx, assetManager)) unknownCall('a Sodax deposit of an unexpected shape');
    const budget = solanaComputeBudget(message);
    if (!budget.ok) return unknownCall(solanaCodecWhy('budget', budget.reason));
    const t = sodaxSolanaTransferCall(message, transferIx, assetManager);
    if (!t.ok) return unknownCall(solanaCodecWhy('transfer', t.reason));
    const call = t.call;

    // Every seat against its pin, compared by address (two seats may share an index; each is compared on its own).
    const seat = (i: number): Uint8Array => call.accounts[i] as Uint8Array;
    const is = (i: number, address: string): boolean => bytesEqual(seat(i), solanaBytes(address));
    const pinned = is(0, signer) && is(1, SOLANA_SYSTEM_PROGRAM) && is(2, network.config) && is(6, network.authority) && is(8, network.connection.program) && is(9, SOLANA_TOKEN_PROGRAM) && is(10, network.connection.config);
    if (!pinned) unknownCall('a Sodax deposit through accounts other than Sodax’s');
    const none = network.assetManager.program;
    let native: boolean;
    let asset: L;
    let mint: string | null = null;
    let tokenAccount: string | null = null;
    let vault: string;
    if (is(3, network.nativeVault) && is(4, none) && is(5, none) && is(7, none)) {
      native = true;
      asset = listing.native;
      vault = network.nativeVault;
    } else if (is(3, none) && !is(4, none) && !is(5, none) && !is(7, none)) {
      native = false;
      mint = base58.encode(seat(7));
      // A listed mint only (an own property: a key like `constructor` is no mint), with its pinned vault.
      asset = Object.hasOwn(listing.tokens, mint) ? (listing.tokens[mint] as L) : unlisted(`the token ${mint}`);
      const tokenVault = Object.hasOwn(network.tokenVaults, mint) ? network.tokenVaults[mint] : undefined;
      if (tokenVault === undefined) return unknownCall('a Sodax deposit of a token with no reviewed vault');
      if (!is(4, tokenVault)) unknownCall('a Sodax deposit through accounts other than Sodax’s');
      const own = solanaTokenAccountBytes(me, seat(7));
      if (own === null || !bytesEqual(seat(5), own)) unknownCall('a Sodax deposit from a token account that isn’t yours');
      tokenAccount = base58.encode(seat(5));
      vault = tokenVault;
    } else return unknownCall('a Sodax deposit of an unexpected shape');

    // The keys: exactly the accounts above, the asset manager and the Compute Budget program, each once; and the
    // writable ones exactly the signer, the config, the vault, the token account (a token) and the connection's config.
    const writable = [signer, network.config, vault, ...(tokenAccount ? [tokenAccount] : []), network.connection.config];
    const readonly = [SOLANA_SYSTEM_PROGRAM, none, network.authority, ...(mint ? [mint] : []), network.connection.program, SOLANA_TOKEN_PROGRAM, SOLANA_COMPUTE_BUDGET_PROGRAM];
    const { numRequiredSignatures, numReadonlyUnsigned } = message.header;
    const names = keys.map((k) => base58.encode(k));
    if (new Set(names).size !== names.length || names.length !== writable.length + readonly.length || numReadonlyUnsigned > names.length - numRequiredSignatures) unknownCall('a Sodax deposit naming accounts it doesn’t use');
    const writableKeys = names.filter((_, i) => i < numRequiredSignatures || i < names.length - numReadonlyUnsigned);
    const readonlyKeys = names.filter((_, i) => i >= numRequiredSignatures && i >= names.length - numReadonlyUnsigned);
    const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));
    if (!sameSet(writableKeys, writable) || !sameSet(readonlyKeys, readonly)) unknownCall('a Sodax deposit that can change accounts it shouldn’t');

    // The destination: the signer's own hub wallet for relay id 1, before the details are read.
    const spoke: SodaxSpokeDeposit = { network, to: `0x${toHex(call.to)}`, signer, nowMs: options.nowMs };
    checkSpokeHubWallet(spoke);
    const hubWallet = sodaxHubWalletOf(network.id, signer);
    const maxFee = budget.budget.maxFeeLamports;
    const hash = `0x${toHex(call.hash)}`;
    const data = options.data;
    if (data === undefined) return Object.freeze({ kind: 'needs_data', chain: 'solana', asset, native, amount: call.amount, hubWallet, extraNativeValue: 0n, maxFee, hash });
    if (!bytesEqual(keccak_256(data), call.hash)) unknownCall('Sodax hub calls that aren’t the ones this deposit signs');
    const route = hubCalls(`0x${toHex(data)}`, asset.sodaxHubAsset, call.amount, options.listing, options.receivers, spoke, options.fees);
    // What the test run must see: from the checked seats and the signer's checked key, never from an argument.
    const solana: SodaxSolanaExpected = Object.freeze({
      signer: base58.encode(me),
      vault,
      tokenAccount,
      mint,
      connection: network.connection.program,
      hubChainId: network.hub.chainId,
      hubAssetManager: network.hub.assetManager,
      hubMessage: `0x${toHex(sodaxSolanaHubMessage({ token: native ? sodaxSolanaNativeToken() : seat(7), from: me, to: call.to, amount: call.amount, hash: call.hash }))}`,
    });
    const r = depositReading<L>({ chain: 'solana', asset, native, amount: call.amount, hubWallet, extraNativeValue: 0n, maxFee }, route);
    return { ...r, solana } as SodaxSolanaDepositReading<L>;
  });
}

// ---- a whole request ----

/**
 * What a decoded request does with Sodax, for a caller that reads one request as a whole (the approval window).
 * `not_sodax`: no call to a pinned Sodax asset manager on its own network (the same address on another network is
 * not Sodax's; a Soroban authorization or typed data is not read here). A Stellar deposit inside a fee-bump envelope
 * or beside other operations is `unread`. Never throws.
 */
export function readSodaxDeposit<A extends SodaxListedAsset>(decoded: DecodedApproval, signer: string, options: SodaxReadOptions<A>): SodaxDepositReading<A> {
  if (decoded.kind === 'sui_tx' && decoded.network === 'mainnet' && decoded.send === 'sodax') {
    // M5g: a whole coin's amount only as the decoder was given it (still checked against the coins, as every reading is).
    const { wholeCoin: _caller, ...rest } = options as SodaxSuiReadOptions<A>;
    const r = readSodaxSuiDeposit(decoded.tx, SUI_NETWORK.chainIdentifier, signer, { ...rest, ...(decoded.wholeCoin ? { wholeCoin: decoded.wholeCoin } : {}) });
    return r.kind === 'whole_coin' ? { kind: 'unread', reason: 'unknown_call', why: 'a Sodax deposit whose amount isn’t one number' } : r;
  }
  if (decoded.kind === 'solana_tx' && decoded.network === 'mainnet' && decoded.send === 'sodax') {
    // Only the details the decoder was given (their hash is checked again here); never a caller's own.
    const r = readSodaxSolanaDeposit(decoded.message, SOLANA_NETWORK.genesisHash, signer, { ...options, data: decoded.sodaxData } as unknown as SodaxSolanaReadOptions<A>);
    // `needs_data` is no reading: refused like any deposit this reader can't read whole.
    return r.kind === 'needs_data' ? { kind: 'unread', reason: 'unknown_call', why: 'Sodax hub calls that aren’t the ones this deposit signs' } : r;
  }
  if (decoded.kind === 'evm_tx') {
    return readSodaxEvmDeposit(decoded.tx, decoded.chainId, signer, options);
  }
  if (decoded.kind === 'stellar_tx') {
    if (decoded.networkPassphrase !== SODAX.stellarNetworkPassphrase) return { kind: 'not_sodax' };
    const ops = decoded.envelope.tx.operations;
    const sodax = ops.filter((op) => op.type === 'invokeHostFunction' && op.hostFunction.type === 'invokeContract' && op.hostFunction.contract === SODAX.assetManagers.stellar);
    if (sodax.length === 0) return { kind: 'not_sodax' };
    if (decoded.envelope.envelope === 'fee_bump' || ops.length !== 1) return { kind: 'unread', reason: 'unknown_call', why: 'a Sodax deposit inside a fee-bump transaction or beside other operations' };
    return readSodaxStellarDeposit(decoded.envelope.tx, decoded.networkPassphrase, 0, signer, options);
  }
  return { kind: 'not_sodax' };
}

// ---- shared with the reader of a swap that starts on Sonic (sodax-sonic-intent.ts) ----

// Core-internal: no package entry exports these (test/sodax-sonic-intent.test.ts checks), so nothing outside core can
// run the destination or terms check without a reader's own contract, network and source checks before it.
export { SODAX_CREATE_INTENT, addressOf, bytesOf, checkSwapDestination, checkSwapTerms, decodeOr, reading, swapFeeEntry, tokenOf, uintOf, unknownCall, wrongDestination };

// ---- shared with the reader of what a Sodax call takes from the signer (sodax-spend.ts) ----

// Core-internal, as above. checkDepositAuth stays part of what a Stellar deposit takes.
export { checkDepositAuth, evmDepositSpend, stellarDepositSpend };
// And with the reader of whom one names (sodax-payees.ts).
export { ERC20_APPROVE, ERC20_TRANSFER, HUB_CALLS, SODAX_SPOKE_TRANSFER, ownRecipient };
