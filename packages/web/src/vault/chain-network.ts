// The vault's network check of a Solana or a Sui transaction, by the network it is checked for (Solana M2d, Sui M2e,
// D1166), kept out of vault.ts so it can be tested without opening the port.
//
// Since M3d the port takes Solana `mainnet` (core isSolanaNetwork); the vault lets such a request reach this check only
// under the staff mainnet demo, in a build with the env's `demoSends` flag, the mainnet view and the test-send check
// (signing.ts solanaMainnetAllowed; vault.ts solanaMainnetRules). Since M3e the same for Sui `mainnet` (core
// isSuiNetwork; signing.ts suiMainnetAllowed; vault.ts suiMainnetRules).
// The mainnet views exist only in a demo build with the manifest's `solana.mainnet` / `sui.mainnet` (none has them).
//
// The test-send check (M2g): in a build with a mainnet view, a Solana devnet or Sui testnet request is also asked of
// mainnet's providers, at the same time as the test network's (withMainnetCheck): refused if they say it is mainnet's
// or can't answer. It narrows the gap one lying test-network provider leaves (it could vouch for a mainnet
// transaction): for Solana to a timing race (security.md "Solana, phase 1"), for Sui to a point in time. A build
// whose manifest names mainnet's providers but whose view refused them at start-up (`mainnetRefused`) fails closed:
// every test-network request that would be asked is refused as `<chain>_mainnet_check_unavailable`.
import { ErrorCode, SUI_TRANSACTION_REFUSALS, type SodaxSuiWholeCoinAmount, type SuiObjectRef, type SuiSodaxOptions, type SuiTransactionData, decodeSolanaMessage, decodeSuiTransactionData, isSuiCoinReservation, liveSuiDeposit, suiTransaction, suiTypeText } from '@hana-id/core';
import { base58 } from '@scure/base';
import { REQUEST_NOT_SIGNED, VaultError } from './errors.ts';
import { SolanaRpcUnavailable, type SolanaView } from './solana.ts';
import { SUI_COIN_UNKNOWN, type SuiGasAnswer, SuiRpcUnavailable, type SuiView } from './sui.ts';
import type { SuiGrpcView } from './sui-grpc.ts';


/** What a mainnet view answers about a test-network transaction: it is mainnet's, or it definitely isn't. */
export type MainnetAnswer = 'on_mainnet' | 'not_on_mainnet';

/** The test-send check of one chain: the mainnet view's question, and the failure class that means it can't answer. */
export interface MainnetCheck {
  readonly chain: 'solana' | 'sui';
  /**
   * Asks the mainnet view; any throw of `unavailable` is "can't answer" (fail closed), any other is rethrown. `signal`
   * aborts when the test-network check has refused: the answer is no longer needed, so its calls stop.
   */
  readonly ask: (signal: AbortSignal) => Promise<MainnetAnswer>;
  readonly unavailable: abstract new (...args: never[]) => Error;
}

/**
 * Runs a test-network check and, in a build with a mainnet view (`mainnet` not null), the test-send check beside it
 * (both start at once; each keeps its own time limit; a test-network refusal aborts the mainnet check), and settles
 * both before answering, so the answer never depends on which came first:
 * - the test-network check's refusal, when it refuses, exactly as it was (its words and data unchanged);
 * - else `api_unavailable`, reason `<chain>_mainnet_check_unavailable`, when the mainnet view can't answer (a provider
 *   down, out of time, out of shape, not mainnet, or the two too far apart);
 * - else 4100, reason `<chain>_is_mainnet`, when the mainnet view says the transaction is mainnet's.
 * Only a definite "not on mainnet" lets the request go on. Both refusals carry REQUEST_NOT_SIGNED and `chain`.
 * With `mainnet` null this is exactly `testnet()`: nothing more is asked.
 */
export async function withMainnetCheck(testnet: () => Promise<void>, mainnet: MainnetCheck | null): Promise<void> {
  if (!mainnet) return testnet();
  // A test-network refusal stops the mainnet check at once (its calls in flight aborted), so the refusal is never held
  // up by the mainnet providers' time limit; it is the answer either way.
  const stop = new AbortController();
  const tested = testnet().catch((e: unknown) => {
    stop.abort();
    throw e;
  });
  const [t, m] = await Promise.allSettled([tested, mainnet.ask(stop.signal)]);
  if (t.status === 'rejected') throw t.reason;
  if (m.status === 'rejected') {
    if (!(m.reason instanceof mainnet.unavailable)) throw m.reason;
    throw new VaultError('api_unavailable', REQUEST_NOT_SIGNED, { reason: `${mainnet.chain}_mainnet_check_unavailable`, chain: mainnet.chain });
  }
  if (m.value !== 'not_on_mainnet') throw new VaultError(ErrorCode.unauthorized, REQUEST_NOT_SIGNED, { reason: `${mainnet.chain}_is_mainnet`, chain: mainnet.chain });
}

/** A network a Solana transaction can be checked for (core's SolanaCheckNetwork, by name here). */
export type SolanaNetworkName = 'devnet' | 'mainnet';

/** The views the vault holds: the build's devnet providers and, only in a demo build with `solana.mainnet`, mainnet's pair. */
export interface SolanaViews {
  readonly devnet: SolanaView | null;
  readonly mainnet: SolanaView | null;
  /**
   * A demo build whose manifest names `solana.mainnet` but whose view refused the providers at start-up: no view, and
   * the test-send check can't be asked, so a devnet request is refused (`solana_mainnet_check_unavailable`), never let
   * through unchecked. Since M3d a mainnet request is refused the same way (the vault's Solana mainnet rule is never
   * set then, so it is refused before this as `mainnet_not_allowed`).
   */
  readonly mainnetRefused?: boolean;
}

/** The test-send check of a build whose mainnet view was refused at start-up: always "can't answer" (fail closed). */
const refusedAtStartUp = (chain: 'solana' | 'sui', unavailable: MainnetCheck['unavailable'], make: () => Error): MainnetCheck => ({
  chain,
  unavailable,
  ask: async () => Promise.reject(make()),
});

/**
 * Whether a Solana transaction may go on to the popup for `network`. Its message names no network, so its recent
 * blockhash must be current on that network's providers (SolanaView: each first proved on the network by its genesis
 * hash; on mainnet both of two, agreeing). Throws:
 * - `unsupportedMethod` when the build has no view for the network (nothing is fetched);
 * - `api_unavailable`, reason `solana_rpc_unavailable`, when any provider fails (fail closed);
 * - 4100, reason `solana_blockhash_unknown`, when a provider doesn't vouch for the blockhash (another network's, or a
 *   stale one).
 * - in a build with mainnet's view, for a devnet request, the test-send check (withMainnetCheck), each only when the
 *   devnet check itself passed: `api_unavailable`, reason `solana_mainnet_check_unavailable`, when the mainnet view
 *   can't answer; 4100, reason `solana_is_mainnet`, when any mainnet provider calls the blockhash current
 *   (SolanaView.blockhashOnAny). A durable-nonce transaction (its blockhash a nonce, current on no network) never
 *   gets here: the signing rule refuses AdvanceNonceAccount in both shapes (core solanaTransaction).
 * The devnet words and data are phase 1's, as they were; mainnet's name the network and carry `network: 'mainnet'`.
 */
export async function checkSolanaNetwork(views: SolanaViews, messageBytes: Uint8Array, network: SolanaNetworkName): Promise<void> {
  const mainnet = network === 'mainnet';
  if (!mainnet && network !== 'devnet') throw new VaultError(ErrorCode.unsupportedMethod, 'Solana is off in this Journear Passport environment');
  const view = mainnet ? views.mainnet : views.devnet;
  // M3d: a mainnet request in a build whose mainnet view was refused at start-up fails closed as a devnet one does
  // (the vault's Solana mainnet rule is never set then, so this is a second line, not the first).
  if (mainnet && !view && views.mainnetRefused === true) throw new VaultError('api_unavailable', REQUEST_NOT_SIGNED, { reason: 'solana_mainnet_check_unavailable', chain: 'solana', network });
  if (!view) throw new VaultError(ErrorCode.unsupportedMethod, mainnet ? 'Solana mainnet is off in this Journear Passport environment' : 'Solana is off in this Journear Passport environment');
  const name = mainnet ? 'Solana mainnet' : 'Solana devnet';
  const extra = mainnet ? { network } : {};
  const blockhash = base58.encode(decodeSolanaMessage(messageBytes).recentBlockhash);
  const onNetwork = async (): Promise<void> => {
    let answer: 'valid' | 'not_valid';
    try {
      answer = await view.currentBlockhash(blockhash);
    } catch (e) {
      if (!(e instanceof SolanaRpcUnavailable)) throw e;
      throw new VaultError('api_unavailable', `Journear couldn’t check this transaction on ${name}, try again`, { reason: 'solana_rpc_unavailable', ...extra });
    }
    if (answer !== 'valid') {
      throw new VaultError(ErrorCode.unauthorized, `This transaction’s recent blockhash is not a current ${name} one: use a fresh one from a ${mainnet ? 'mainnet' : 'devnet'} RPC`, {
        reason: 'solana_blockhash_unknown',
        chain: 'solana',
        blockhash,
        ...extra,
      });
    }
  };
  await withMainnetCheck(onNetwork, solanaTestSend(views, blockhash, network));
}

/**
 * The Solana test-send check (M2g): a devnet request in a build with mainnet's view is also asked of it, about the same
 * blockhash. Only a definite "no provider calls it current" passes (the reverse agreement, blockhashOnAny). Null (no
 * check) for a mainnet request or without the view.
 */
function solanaTestSend(views: SolanaViews, blockhash: string, network: SolanaNetworkName): MainnetCheck | null {
  const mainnetView = views.mainnet;
  if (network !== 'devnet') return null;
  if (!mainnetView) return views.mainnetRefused === true ? refusedAtStartUp('solana', SolanaRpcUnavailable, () => new SolanaRpcUnavailable('Solana mainnet: its providers were refused at start-up')) : null;
  return { chain: 'solana', unavailable: SolanaRpcUnavailable, ask: async (signal) => ((await mainnetView.blockhashOnAny(blockhash, signal)) === 'not_current' ? 'not_on_mainnet' : 'on_mainnet') };
}

/**
 * M3d's tie to the test-send check (the M3 plan, section 1.6): whether a devnet request in this build would be asked of
 * Solana mainnet's view (solanaTestSend, the check D1165 added). The vault sets its Solana mainnet rule only when this
 * is true, so mainnet sends can't be on in a build where a devnet send could pass for one unchecked.
 */
export function solanaTestSendWired(views: SolanaViews): boolean {
  return views.mainnet !== null && views.mainnetRefused !== true && solanaTestSend(views, '11111111111111111111111111111111', 'devnet') !== null;
}

/**
 * The test-send check asked again just before signing (M2g, M1): after the user approved, right before the key is
 * used. The first check ran before the popup; a mainnet blockhash stays valid for 60-90 s, so one made up to roughly 15-20 s
 * ahead of a lagging provider, unseen then, is seen seconds later. The same refusals, from the same view: 4100
 * `solana_is_mainnet` when any mainnet provider calls the blockhash current, `api_unavailable`
 * `solana_mainnet_check_unavailable` when the view can't answer. Nothing is asked for a mainnet request or without
 * the view (then nothing changes). The devnet providers aren't asked again: they vouched before the popup.
 */
export async function recheckSolanaMainnet(views: SolanaViews, messageBytes: Uint8Array, network: SolanaNetworkName): Promise<void> {
  // M3d: a mainnet request is asked again too, of the same view, as before the popup (both providers vouch for the
  // blockhash on mainnet; no test-send check, which is a devnet request's): a provider that stopped vouching, or can't
  // answer, signs nothing. Its refusals are checkSolanaNetwork's for mainnet.
  if (network === 'mainnet') return checkSolanaNetwork(views, messageBytes, 'mainnet');
  if (network !== 'devnet' || (!views.mainnet && views.mainnetRefused !== true)) return;
  const blockhash = base58.encode(decodeSolanaMessage(messageBytes).recentBlockhash);
  await withMainnetCheck(async () => undefined, solanaTestSend(views, blockhash, network));
}

/** Gate 1's refusal: the words already signed off for a Sodax program changed since the review (Sui's, the same line). */
export const SOLANA_SODAX_CHANGED: string = SUI_TRANSACTION_REFUSALS.sui_sodax_changed;

/**
 * The Sodax upgrade check (M6g; the first of a Solana Sodax deposit's two gates): asked before the popup and again just
 * before the key is used, beside the mainnet blockhash check (the vault, sign()). The mainnet view's providers must all
 * read Sodax's two programs, their code's head and size, and the asset manager's config exactly as pinned (core
 * SODAX_SOLANA_UPGRADE_PINS; SolanaView.sodaxUpgradeCheck). Throws:
 * - `api_unavailable`, reason `solana_mainnet_check_unavailable`, in a build whose mainnet view was refused at start-up;
 * - `unsupportedMethod` with no mainnet view (nothing is fetched);
 * - 4100, reason `solana_sodax_changed`, when any provider reads a change (the words already used for Sui's);
 * - `api_unavailable`, reason `solana_rpc_unavailable`, when it can't answer: the mainnet check's own words and data.
 * Only 'unchanged' returns. Read only.
 */
export async function checkSodaxSolanaUpgrade(views: SolanaViews): Promise<void> {
  const view = views.mainnet;
  if (!view && views.mainnetRefused === true) throw new VaultError('api_unavailable', REQUEST_NOT_SIGNED, { reason: 'solana_mainnet_check_unavailable', chain: 'solana', network: 'mainnet' });
  if (!view) throw new VaultError(ErrorCode.unsupportedMethod, 'Solana mainnet is off in this Journear Passport environment');
  let verdict: 'unchanged' | 'changed';
  try {
    verdict = await view.sodaxUpgradeCheck();
  } catch (e) {
    if (!(e instanceof SolanaRpcUnavailable)) throw e;
    throw new VaultError('api_unavailable', 'Journear couldn’t check this transaction on Solana mainnet, try again', { reason: 'solana_rpc_unavailable', network: 'mainnet' });
  }
  if (verdict !== 'unchanged') throw new VaultError(ErrorCode.unauthorized, SOLANA_SODAX_CHANGED, { reason: 'solana_sodax_changed', chain: 'solana', network: 'mainnet' });
}

/** A network a Sui transaction can be checked for (core's SuiCheckNetwork, by name here). */
export type SuiNetworkName = 'testnet' | 'mainnet';

/**
 * The views the vault holds: the build's testnet GraphQL providers (SuiView, Sui phase 1) and, only in a demo build
 * with `sui.mainnet`, mainnet's gRPC-web pair (SuiGrpcView, M2e).
 */
export interface SuiViews {
  readonly testnet: SuiView | null;
  readonly mainnet: SuiGrpcView | null;
  /** As SolanaViews' (a `sui.mainnet` the view refused at start-up): a testnet request with a coin is refused. */
  readonly mainnetRefused?: boolean;
}

/** Mainnet's words for a token send's coins not there (the testnet ones are SUI_COIN_UNKNOWN, approved in Sui phase 3). */
export const SUI_MAINNET_COIN_UNKNOWN = 'This transaction’s coins aren’t on Sui mainnet: build it again from a mainnet RPC';

/**
 * Whether a Sui transaction may go on to the popup for `network`. Its bytes name the network only through the objects
 * it spends, so each gas coin, and each coin of a token send, must exist at exactly its version and digest, owned by
 * `owner`, on that network's providers (testnet: every one the build names, SuiView; mainnet: both of two, agreeing,
 * SuiGrpcView). A coin reservation (the address balance) is no object to look up: the rule checks it offline (core
 * suiCoinReservationId). Throws:
 * - `unsupportedMethod` when the build has no view for the network (nothing is fetched);
 * - `api_unavailable`, reason `sui_rpc_unavailable`, when any provider fails (fail closed);
 * - 4100, reason `sui_gas_unknown`, when a provider doesn't vouch for a gas coin (another network's, or another's);
 * - 4100, reason `sui_coin_unknown`, when the gas coins stood and a provider doesn't vouch for a token send's coin.
 * - in a build with mainnet's pair, for a testnet request with any coin, the test-send check (withMainnetCheck):
 *   `api_unavailable`, reason `sui_mainnet_check_unavailable`, or 4100, reason `sui_is_mainnet` (any coin on mainnet at
 *   its id, version and digest, on either provider), each only when the testnet check itself passed.
 * The testnet words and data are Sui phase 1's and 3's, as they were; mainnet's name the network and carry
 * `network: 'mainnet'`. The vault doesn't check a coin's type: a wrong one fails on chain.
 *
 * M5f: `sodax`, the demo's Sodax option (signing.ts suiSodaxOptions), on mainnet only: the rule then also reads a Sodax
 * swap or bridge, and every coin object it spends (each owned-object input; the reader allows no other) is asked
 * beside the gas coins, on both providers, as a token send's are. Returns that same option only for a transaction read
 * as a Sodax deposit whose coins both providers vouched for (what the signer may then be given), else null. Without
 * the option, or off mainnet, nothing changes.
 */
export async function checkSuiNetwork(views: SuiViews, txBytes: Uint8Array, owner: string, network: SuiNetworkName, sodax?: SuiSodaxOptions): Promise<SuiSodaxOptions | null> {
  const mainnet = network === 'mainnet';
  if (!mainnet && network !== 'testnet') throw new VaultError(ErrorCode.unsupportedMethod, 'Sui is off in this Journear Passport environment');
  const view = mainnet ? views.mainnet : views.testnet;
  // M3e: a mainnet request in a build whose mainnet view was refused at start-up fails closed as a testnet one does
  // (the vault's Sui mainnet rule is never set then, so this is a second line, not the first).
  if (mainnet && !view && views.mainnetRefused === true) throw new VaultError('api_unavailable', REQUEST_NOT_SIGNED, { reason: 'sui_mainnet_check_unavailable', chain: 'sui', network });
  if (!view) throw new VaultError(ErrorCode.unsupportedMethod, mainnet ? 'Sui mainnet is off in this Journear Passport environment' : 'Sui is off in this Journear Passport environment');
  const extra = mainnet ? { network } : {};
  // The coins only. A token send's own coins (Sui phase 3) are asked in the same query: with no gas coin at all (the
  // fee from the address balance), they are what proves the transaction is the network's. The token send is read by
  // the signing rule for the request's network (M3c: the rules take the network, as signing.ts passes it; another
  // network's reservation or expiry is refused). A transaction the rule refuses is refused here too, in the rule's
  // words (as signing.ts refuses it before this check), before any provider is asked: it is never checked as one
  // without token coins.
  const tx = decodeSuiTransactionData(txBytes);
  const option = mainnet && sodax ? sodax : undefined;
  const checked = option ? suiTransaction(tx, owner, 'mainnet', { sodax: option }) : suiTransaction(tx, owner, network);
  if (!checked.ok) throw new VaultError(ErrorCode.unauthorized, checked.message, { reason: checked.reason, chain: 'sui', ...extra });
  const coins = tx.gas.payment.filter((c) => !isSuiCoinReservation(c));
  const tokenCoins = checked.send === 'token' ? checked.tokenSend.coins : checked.send === 'sodax' ? depositCoins(tx) : [];
  const onNetwork = async (): Promise<void> => {
    let answer: SuiGasAnswer;
    try {
      answer = mainnet ? await (view as SuiGrpcView).coinsOn(coins, owner, tokenCoins) : await (view as SuiView).testnetGasCoins(coins, owner, tokenCoins);
    } catch (e) {
      if (!(e instanceof SuiRpcUnavailable)) throw e;
      throw new VaultError('api_unavailable', `Journear couldn’t check this transaction on Sui ${network}, try again`, { reason: 'sui_rpc_unavailable', ...extra });
    }
    if (answer === 'not_valid') {
      throw new VaultError(ErrorCode.unauthorized, `This transaction’s gas coins aren’t on Sui ${network}: build it again from a ${network} RPC`, { reason: 'sui_gas_unknown', chain: 'sui', ...extra });
    }
    if (answer !== 'valid') throw new VaultError(ErrorCode.unauthorized, mainnet ? SUI_MAINNET_COIN_UNKNOWN : SUI_COIN_UNKNOWN, { reason: 'sui_coin_unknown', chain: 'sui', ...extra });
  };
  // The test-send check: a testnet request in a build with mainnet's pair is also asked of it, with the coins the one
  // rule evaluation above gave. The one shape with no coin object at all is a plain SUI send paid by the address
  // balance's reservation alone (a token send always names its token coins, and a plain send's empty payment is
  // refused): there is nothing to ask, and nothing to need, as the reservation's id is masked by testnet's chain
  // identifier, so the rule has bound it to testnet offline.
  await withMainnetCheck(onNetwork, suiTestSend(views, [...coins, ...tokenCoins], network));
  return checked.send === 'sodax' && option ? option : null;
}

/**
 * M5g: the amount of a Sodax deposit from Sui that hands over whole coins, for the demo's Sodax option (`sodax`, as
 * signing.ts suiSodaxOptions gives it, without an amount): null when the bytes, read with that option, are anything but
 * such a deposit, or when no Sui entry is live (liveSuiDeposit, the bridge's or the swap's: the demo signs nothing on
 * Sui then); nothing is asked of a provider then, and the rules refuse or read it as before. Otherwise the coins the reading names
 * (`coins`, each id, version and digest) and their total, read from both of Sui mainnet's providers and agreed
 * (SuiGrpcView.wholeCoinTotal: each balance from the coin's own bytes, which must hash to the digest the transaction
 * names). The vault then reads the deposit again with exactly this (SodaxSuiReadOptions.wholeCoin), which binds it to
 * those coins, and the demo caps and shows that amount. Throws, before any popup:
 * - `unsupportedMethod` without Sui mainnet's view; `api_unavailable`, reason `sui_mainnet_check_unavailable`, when it
 *   was refused at start-up;
 * - `api_unavailable`, reason `sui_rpc_unavailable`, when either provider fails (fail closed);
 * - 4100, reason `sui_coin_unknown` (SUI_MAINNET_COIN_UNKNOWN), when either provider doesn't vouch for a coin's
 *   balance at its version and digest, or the two disagree.
 */
export async function readSuiWholeCoin(views: SuiViews, txBytes: Uint8Array, owner: string, sodax: SuiSodaxOptions): Promise<SodaxSuiWholeCoinAmount | null> {
  let tx: SuiTransactionData;
  try {
    tx = decodeSuiTransactionData(txBytes);
  } catch {
    return null; // The rules refuse it (malformed), as before.
  }
  const { wholeCoin: _ignored, ...option } = sodax;
  const checked = suiTransaction(tx, owner, 'mainnet', { sodax: option });
  if (checked.ok || !checked.wholeCoin) return null;
  // No live, signed Sui entry: nothing on Sui can be signed, so no provider is asked (the rules refuse it).
  if (!liveSuiDeposit('bridge') && !liveSuiDeposit('swap')) return null;
  const coins = checked.wholeCoin.coins;
  const call = tx.commands.at(-1);
  const t = call?.kind === 'MoveCall' ? call.typeArguments[0] : undefined;
  if (!t) return null;
  const extra = { chain: 'sui', network: 'mainnet' } as const;
  const view = views.mainnet;
  if (!view && views.mainnetRefused === true) throw new VaultError('api_unavailable', REQUEST_NOT_SIGNED, { reason: 'sui_mainnet_check_unavailable', ...extra });
  if (!view) throw new VaultError(ErrorCode.unsupportedMethod, 'Sui mainnet is off in this Journear Passport environment');
  let total: bigint | 'not_valid';
  try {
    total = await view.wholeCoinTotal(coins, owner, suiTypeText(t));
  } catch (e) {
    if (!(e instanceof SuiRpcUnavailable)) throw e;
    throw new VaultError('api_unavailable', 'Journear couldn’t check this transaction on Sui mainnet, try again', { reason: 'sui_rpc_unavailable', network: 'mainnet' });
  }
  if (total === 'not_valid' || total === 0n) throw new VaultError(ErrorCode.unauthorized, SUI_MAINNET_COIN_UNKNOWN, { reason: 'sui_coin_unknown', ...extra });
  return Object.freeze({ coins: Object.freeze(coins.map((c) => Object.freeze({ ...c }))), amount: total });
}

/** The coin objects a Sodax deposit spends: every owned-object input (the reader allows no other owned object). */
function depositCoins(tx: SuiTransactionData): SuiObjectRef[] {
  return tx.inputs.flatMap((i) => (i.kind === 'ImmOrOwnedObject' ? [i.ref] : []));
}

/** The test-send check of a Sui request (M2g): only a testnet request with a coin, in a build with mainnet's pair. */
function suiTestSend(views: SuiViews, all: readonly SuiObjectRef[], network: SuiNetworkName): MainnetCheck | null {
  if (network !== 'testnet' || all.length === 0) return null;
  const mainnetView = views.mainnet;
  if (mainnetView) return { chain: 'sui', unavailable: SuiRpcUnavailable, ask: async (signal) => ((await mainnetView.anyCoinOn(all, signal)) === 'not_held' ? 'not_on_mainnet' : 'on_mainnet') };
  return views.mainnetRefused === true ? refusedAtStartUp('sui', SuiRpcUnavailable, () => new SuiRpcUnavailable('Sui mainnet: its providers were refused at start-up')) : null;
}

/**
 * M3e's tie to the test-send check (the M3 plan, section 1.6), Sui's twin of solanaTestSendWired: whether a testnet
 * request with a coin in this build would be asked of Sui mainnet's view (checkSuiNetwork's anyCoinOn). The vault sets
 * its Sui mainnet rule only when this is true, so mainnet sends can't be on in a build where a testnet send could pass
 * for one unchecked.
 */
export function suiTestSendWired(views: SuiViews): boolean {
  const anyCoin: SuiObjectRef = { objectId: `0x${'11'.repeat(32)}`, version: 1n, digest: '11111111111111111111111111111111' };
  return views.mainnet !== null && views.mainnetRefused !== true && suiTestSend(views, [anyCoin], 'testnet') !== null;
}
