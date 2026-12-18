// Test apps and mainnet chains (docs/decisions.md D39). A `pk_test_` app's keys come from the testnet MPC, whose keys
// can be stolen (weaker operator and node standards) or lost (a network reset changes every address), so the vault
// never signs anything for such an app that a mainnet would accept:
// - Stellar: a transaction or auth entry for the public network's passphrase is refused (it is the only mainnet; a
//   signature for any other passphrase is invalid there).
// - EVM: an explicit allowlist of known testnet chain IDs. Anything else is treated as a mainnet and refused, which is
//   safer than a denylist of mainnets (a new or unknown chain is refused, not allowed).
// - Typed data is refused when its domain names a chain outside the allowlist. Messages and typed data without a
//   chainId name no network (D35) and are not refused.
// - Raw signing is refused outright for test apps: a raw digest can be a mainnet transaction's hash, and nothing in
//   the request says which network it is for.
// The partner client applies the same rules to eth_sendTransaction and wallet_switchEthereumChain/addEthereumChain,
// for a clear error before anything is filled or switched; the vault's check is the one that counts.
import { isHashMessage, isSolanaSuiHashText, isStellarHashMessage } from './decode/message.ts';
import { readableText, solanaMessageText } from './solana/message.ts';
import { type PortRequest, type SignMethod, approvalContent } from './protocol.ts';
import { normalizeTypedData, typedDataChainId } from './typed-data.ts';

export const STELLAR_MAINNET_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

/** EVM chains a test app may use, by chain ID. Everything else counts as a mainnet for a test app. */
export const TEST_EVM_CHAINS: Readonly<Record<number, string>> = Object.freeze({
  11155111: 'Sepolia',
  17000: 'Holesky',
  84532: 'Base Sepolia',
  421614: 'Arbitrum Sepolia',
  11155420: 'OP Sepolia',
  57054: 'Sonic Blaze testnet',
  14601: 'Sonic testnet',
  560048: 'Hoodi',
  97: 'BNB Smart Chain testnet',
  80002: 'Polygon Amoy',
  43113: 'Avalanche Fuji',
  31337: 'Local (Hardhat, Anvil)',
  1337: 'Local (Ganache, Geth dev)',
});

/**
 * EVM mainnets Hana can name, by chain ID. For display only: it allows nothing (a test app signs for none of them
 * outside the mainnet demo's own list). It holds every EVM chain Sodax's SDK listed in @sodax/types 2.2.0, each checked
 * against the chain's own docs and the public chain registries. Monad (143), added in 2.4.0, is not supported and not
 * named: it reads as any chain Hana doesn't know. 999 is HyperEVM in its docs and on chainlist.org, and
 * a Wanchain test network that is still running in ethereum-lists: one number, so one signature is good on both, and
 * "real money" is the safe name for it. 999 must never join TEST_EVM_CHAINS.
 */
export const KNOWN_EVM_MAINNETS: Readonly<Record<number, string>> = Object.freeze({
  1: 'Ethereum',
  10: 'OP Mainnet',
  56: 'BNB Smart Chain',
  137: 'Polygon',
  146: 'Sonic',
  151: 'Redbelly Network',
  295: 'Hedera',
  999: 'HyperEVM',
  1890: 'LightLink',
  4663: 'Robinhood Chain',
  8217: 'Kaia',
  8453: 'Base',
  42161: 'Arbitrum One',
  43114: 'Avalanche C-Chain',
});

/**
 * The native coin's symbol on the chains Hana can name; every other named chain's is ETH (LightLink's and Robinhood
 * Chain's too). On every named chain a transaction's value and fee count that coin in 18 decimals, Hedera included:
 * its JSON-RPC relay takes HBAR in weibars (10^10 to a tinybar); HBAR's 8-decimal tinybars exist only inside
 * programs, whose amounts Hana never shows as the coin.
 */
const EVM_NATIVE_SYMBOLS: Readonly<Record<number, string>> = Object.freeze({
  56: 'BNB',
  97: 'tBNB',
  137: 'POL',
  80002: 'POL',
  146: 'S',
  57054: 'S',
  14601: 'S',
  43114: 'AVAX',
  43113: 'AVAX',
  151: 'RBNT',
  295: 'HBAR',
  999: 'HYPE',
  8217: 'KAIA',
});

/**
 * How many decimals a transaction's value and fee count the native coin in, on every EVM chain (Hedera included, see
 * above; an unknown chain too). Every surface that turns a raw native amount into the coin reads this.
 */
export const EVM_NATIVE_DECIMALS = 18;

/**
 * The name of the unit a raw native amount is counted in, where it isn't "wei" (D910, D922): Hedera's relay calls the
 * 18-decimal unit of HBAR a weibar, on its mainnet (295) and on its test networks (296 testnet, 297 previewnet; the
 * same relay, docs.hedera.com/evm/development/json-rpc). The test networks stay unnamed (a unit isn't a name: their
 * coin still reads "this network's own coin"). Every chain not listed says "wei", an unknown one too.
 */
const EVM_SMALLEST_UNIT_NAMES: Readonly<Record<number, string>> = Object.freeze({
  295: 'weibars',
  296: 'weibars',
  297: 'weibars',
});

export interface EvmNativeUnits {
  /** What a raw native amount's number is counted in: "wei", or "weibars" on Hedera. */
  readonly smallest: string;
  /** Decimals from that unit to one coin: always EVM_NATIVE_DECIMALS. */
  readonly decimals: number;
  /**
   * The unit a gas price is shown in, with its decimals from the smallest unit: "gwei" (9) where the smallest unit is
   * wei. Null on a chain with its own unit name, which has no "gwei" to borrow: its gas price is shown as the value
   * rows are, the coin and the raw number ("0.00000071 HBAR (710000000000 weibars)").
   */
  readonly gasPrice: { readonly name: string; readonly decimals: number } | null;
}

/** The units a raw native amount and a gas price are shown in on this chain (the approval window's details, the consent screen). */
export function evmNativeUnits(chainId: number): EvmNativeUnits {
  const named = Number.isSafeInteger(chainId) && Object.hasOwn(EVM_SMALLEST_UNIT_NAMES, chainId) ? (EVM_SMALLEST_UNIT_NAMES[chainId] as string) : null;
  return named === null
    ? { smallest: 'wei', decimals: EVM_NATIVE_DECIMALS, gasPrice: { name: 'gwei', decimals: 9 } }
    : { smallest: named, decimals: EVM_NATIVE_DECIMALS, gasPrice: null };
}

export interface EvmChainInfo {
  /**
   * Hana's own name for the network as a user reads it: "Base Sepolia (test network)", "Base (real money)",
   * "Local test network" (one name for both local chains; which tool runs it is no help to a user). The chain's
   * number is never in it (it lives in the folded details).
   */
  readonly label: string;
  /** The plain name alone, for a sentence: "Base Sepolia", "Sonic" (a "testnet" suffix dropped), "the local test network". */
  readonly name: string;
  readonly testnet: boolean;
  /** The native coin's symbol: "ETH". */
  readonly nativeSymbol: string;
}

/**
 * Hana's name and native coin for an EVM chain ID, from its own tables only (a name an app supplies is never shown
 * as the chain's), or null for a chain Hana doesn't know: show its number.
 */
export function evmChainInfo(chainId: number): EvmChainInfo | null {
  if (!Number.isSafeInteger(chainId)) return null;
  const testnet = Object.hasOwn(TEST_EVM_CHAINS, chainId);
  const name = testnet ? TEST_EVM_CHAINS[chainId] : Object.hasOwn(KNOWN_EVM_MAINNETS, chainId) ? KNOWN_EVM_MAINNETS[chainId] : undefined;
  if (name === undefined) return null;
  const local = name.startsWith('Local');
  const plain = local ? 'the local test network' : name.replace(/\s+testnet$/iu, '');
  const label = local ? 'Local test network' : testnet ? `${plain} (test network)` : `${plain} (real money)`;
  return { label, name: plain, testnet, nativeSymbol: Object.hasOwn(EVM_NATIVE_SYMBOLS, chainId) ? (EVM_NATIVE_SYMBOLS[chainId] as string) : 'ETH' };
}

// The mainnet demo (D428): the mainnets a `pk_test_` app with Hana's demo on may sign for are Base (8453), Arbitrum
// (42161, the same cap and checks; D1143) and Stellar's public network. The vault
// decides with the app's setting and the per-transaction cap (`@hana-id/core/mainnet-demo`); the partner client lets
// the vault's chains through its own early check only while its vault says the demo is on (the `mainnetDemo` port
// event), and the vault's answer is the one that counts. The constants live in demo-config.ts (no imports) for the API Worker.
export { MAINNET_DEMO_BALANCE_ENDPOINTS, MAINNET_DEMO_BALANCE_ORIGINS, MAINNET_DEMO_EVM_CHAINS, MAINNET_DEMO_TX_CAP_USD_MICROS } from './demo-config.ts';

export const isTestPublishableKey = (pk: string): boolean => pk.startsWith('pk_test_');

/** Whether a test app may use this EVM chain (it is on the testnet allowlist). */
export const isTestEvmChain = (chainId: number): boolean => Number.isSafeInteger(chainId) && Object.hasOwn(TEST_EVM_CHAINS, chainId);

/** Whether a test app may sign for this Stellar network. */
export const isTestStellarNetwork = (passphrase: string): boolean => passphrase !== STELLAR_MAINNET_PASSPHRASE;

/** Whether a test app may sign a NEAR transaction or delegate action for this network (testnet only). */
export const isTestNearNetwork = (network: string): boolean => network === 'testnet';

/** The user-facing explanation (vault errors, the partner client's errors, the approval popup). */
export const TEST_APP_NETWORK_RULE = 'Test apps (pk_test_ keys) can sign only for test networks: Journear Passport refuses Stellar mainnet, NEAR mainnet and EVM chains outside its testnet list';

/**
 * The refusal of a Solana or Sui mainnet request outside Journear's staff mainnet demo (`mainnet_not_allowed`), for
 * every app: a live app's request is refused there too, so the test-app line would be wrong for it.
 */
export const SOLANA_MAINNET_OFF = 'Journear doesn’t sign on Solana mainnet yet.';
export const SUI_MAINNET_OFF = 'Journear doesn’t sign on Sui mainnet yet.';

/** The words of a `mainnet_not_allowed` refusal for `chain`: Solana's and Sui's own lines, else the test-app rule. */
export function mainnetNotAllowedLine(chain: string): string {
  return chain === 'solana' ? SOLANA_MAINNET_OFF : chain === 'sui' ? SUI_MAINNET_OFF : TEST_APP_NETWORK_RULE;
}

/** Why a test app's raw request is refused (a raw digest names no network, so it could be a mainnet transaction). */
export const TEST_APP_RAW_RULE = 'Test apps (pk_test_ keys) can’t use raw signing: a raw digest can be a mainnet transaction';

/**
 * Why a test app's message that is a blind hash (`isHashMessage`) is refused, reason
 * `hash_message_not_allowed_for_test_apps`: a hash names no network, so it could authorise a mainnet action.
 */
export const TEST_APP_HASH_RULE = 'Test apps (pk_test_ keys) can’t sign a hash: it can be a mainnet action';

/** Why a live app's message that is a blind hash is refused while the app's raw signing is off, reason `hash_message_off`. */
export const HASH_MESSAGE_OFF_RULE = 'Signing a hash is off for this app';

/** The sign methods whose message the blind-hash rule reads. */
const HASH_RULE_METHODS: ReadonlySet<SignMethod> = new Set<SignMethod>(['personal_sign', 'stellar_signMessage', 'solana_signMessage', 'sui_signPersonalMessage']);

/**
 * Whether a sign request is a message that is a blind hash: a `personal_sign`, `stellar_signMessage`,
 * `solana_signMessage` or `sui_signPersonalMessage` whose message is exactly 32 bytes, or text that is only a 32-byte
 * hash in hex (`isHashMessage`); for Stellar also text that is exactly a 32-byte hash in canonical standard base64
 * (`isStellarHashMessage`). For EVM and Stellar, of the bytes signed. For Solana and Sui, of the text the window
 * shows (their own rule signs only readable text; base58 of 32 bytes counts there too): a Solana off-chain message's
 * body, else the bytes as text, so 32
 * bytes that aren't text are their own rule's refusal, never this one's. Such a message follows the raw-signing rule:
 * refused for every test app, and for a live app unless its raw signing is `approval`. False for every other method,
 * and for a message that doesn't parse (refused as malformed elsewhere).
 */
export function isBlindHashRequest(request: Extract<PortRequest, { method: SignMethod }>): boolean {
  if (!HASH_RULE_METHODS.has(request.method)) return false;
  let bytes: Uint8Array;
  try {
    bytes = approvalContent(request).bytes;
  } catch {
    return false;
  }
  if (request.method === 'solana_signMessage') return isSolanaHashMessage(bytes);
  if (request.method === 'sui_signPersonalMessage') return isSuiHashMessage(bytes);
  if (request.method === 'stellar_signMessage') return isStellarHashMessage(bytes);
  return isHashMessage(bytes);
}

/**
 * A Solana message (the bytes signed) that is a blind hash: the text it shows, an off-chain message's body or else the
 * whole message, is 32 bytes, only a 32-byte hash in hex, or exactly 32 bytes in canonical base58
 * (`isSolanaSuiHashText`). False when it shows no readable text.
 */
export function isSolanaHashMessage(bytes: Uint8Array): boolean {
  const text = solanaMessageText(bytes);
  return text !== null && isSolanaSuiHashText(text);
}

/**
 * A Sui personal message (its bytes) that is a blind hash: readable text of 32 bytes, only a 32-byte hash in hex, or
 * exactly 32 bytes in canonical base58 (`isSolanaSuiHashText`).
 */
export function isSuiHashMessage(bytes: Uint8Array): boolean {
  const text = readableText(bytes);
  return text !== null && isSolanaSuiHashText(text);
}

export { isHashMessage, isStellarHashMessage };

/** A mainnet a test app may not sign for, as the request names it. */
export type MainnetRefusal =
  | { chain: 'stellar'; networkPassphrase: string }
  | { chain: 'evm'; chainId: number }
  | { chain: 'near'; network: string }
  | { chain: 'solana'; network: 'mainnet' }
  | { chain: 'sui'; network: 'mainnet' };

/**
 * The mainnet this sign request is for, or null when a test app may sign it (a test network, or a request that names
 * no network). Throws on a request that doesn't parse (the caller refuses those first).
 */
export function mainnetOfRequest(request: Extract<PortRequest, { method: SignMethod }>): MainnetRefusal | null {
  switch (request.method) {
    case 'stellar_signTransaction':
    case 'stellar_signAuthEntry': {
      const passphrase = request.params.networkPassphrase;
      return isTestStellarNetwork(passphrase) ? null : { chain: 'stellar', networkPassphrase: passphrase };
    }
    case 'eth_signTransaction': {
      const context = approvalContent(request).context;
      const chainId = 'chainId' in context ? context.chainId : 0;
      return isTestEvmChain(chainId) ? null : { chain: 'evm', chainId };
    }
    case 'eth_signTypedData_v4': {
      const chainId = typedDataChainId(normalizeTypedData(request.params[1]));
      return chainId === null || isTestEvmChain(chainId) ? null : { chain: 'evm', chainId };
    }
    case 'evm_sendSponsored':
      return isTestEvmChain(request.params.chainId) ? null : { chain: 'evm', chainId: request.params.chainId };
    case 'near_signTransaction':
    case 'near_signDelegateAction':
      // The request names its network; NEAR's bytes don't (a testnet transaction is tied to testnet by its block hash,
      // which the vault checks for a test app: D726).
      return isTestNearNetwork(request.params.network) ? null : { chain: 'near', network: request.params.network };
    case 'stellar_signMessage':
    case 'personal_sign':
    case 'hana_signRaw':
    case 'near_signMessage':
      return null;
    case 'solana_signTransaction':
      // Phase 1 (D1095): a request naming devnet is a test one; the vault checks the transaction's recent blockhash on
      // the env's devnet providers before any popup. M3d: one naming mainnet is mainnet's, so a test app signs it only
      // under the mainnet demo (valued under its cap), after both mainnet providers vouch for the blockhash.
      return request.params.network === 'mainnet' ? { chain: 'solana', network: 'mainnet' } : null;
    case 'sui_signTransaction':
      // Phase 1 (D1095): a request naming testnet is a test one; the vault checks the transaction's coins on the env's
      // testnet providers before any popup. M3e: one naming mainnet is mainnet's, so a test app signs it only under the
      // mainnet demo (valued under its cap), after both mainnet providers vouch for its coins.
      return request.params.network === 'mainnet' ? { chain: 'sui', network: 'mainnet' } : null;
    case 'solana_signMessage':
    case 'sui_signPersonalMessage':
      // A message names no network (as personal_sign and NEP-413).
      return null;
  }
}
