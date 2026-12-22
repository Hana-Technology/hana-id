// The Sui sign path shared by `@hana-id/sodax/sui`'s wallet-list entry (sui-wallet.ts) and its direct provider
// (sui-provider.ts); signSuiAppTransaction runs the three steps for both:
//
//   1. the exact bytes that would be signed: the app's transaction (Wallet Standard hands the wallet JSON, not bytes)
//      built with the app's own @mysten/sui against a node of the network, the sender set to the user;
//   2. core's own rule on them, the one the vault runs (suiSendTransaction for a transaction, classifySuiMessage for a
//      personal message). A refusal throws 4100 with the rule's own `reason` and words, before any request;
//   3. otherwise `hana.sui`, where the vault decides again, shows its window and signs.
//
// Step 2 can only refuse earlier: it never lets through what the vault would refuse, and the add-on never signs or
// holds a key. Bytes that don't decode go on to the vault, which refuses them in its own words. What the rule can't
// see from here (whether this env's token-send check is on, whether the gas coins exist on the network, whether this app
// may sign on mainnet) stays the vault's.
//
// Networks are named once, in SODAX_SUI_CHAINS and SUI_CHAIN_IDENTIFIERS, so another network is one entry in each
// when `hana.sui` signs for it.
//
// The Sui library is described here by the few members used (SuiLibrary), never by @mysten/sui's own types: those
// stay in sui-peer.ts, out of every published declaration, so a partner's TypeScript never needs @mysten/sui.
import { ErrorCode, SUI_MAINNET_CHAIN_IDENTIFIER, SUI_TESTNET_CHAIN_IDENTIFIER, base64Decode, classifySuiMessage, decodeSuiTransactionData, suiAddress, suiSendTransaction, suiTransactionSignedBy } from '@hana-id/core';
import type { HanaClient, SuiSignPersonalMessageResult, SuiSignTransactionParams } from '@hana-id/web';
import { HanaError, RpcCode } from '@hana-id/web';
import { unlessAborted } from './http.ts';

/**
 * The Sui networks the entry takes: `'testnet'`, and `'mainnet'` for Journear's staff mainnet demo. The add-on is never
 * the gate: the vault signs mainnet only for a test app with the staff switch on, in a build with that rule, and refuses
 * every other app's mainnet request (4100 `mainnet_not_allowed`) before any window.
 */
export type SodaxSuiNetwork = SuiSignTransactionParams['network'];

/** Each network's Wallet Standard chain id, as a Sui wallet list matches it. */
export const SODAX_SUI_CHAINS: { readonly [N in SodaxSuiNetwork]: `sui:${N}` } = Object.freeze({ testnet: 'sui:testnet', mainnet: 'sui:mainnet' });

/** Each network's chain identifier (its genesis checkpoint digest, base58), as its nodes report it. */
export const SUI_CHAIN_IDENTIFIERS: Readonly<Record<SodaxSuiNetwork, string>> = Object.freeze({ testnet: SUI_TESTNET_CHAIN_IDENTIFIER, mainnet: SUI_MAINNET_CHAIN_IDENTIFIER });

/** What the Sui entry needs from the client (createHana). */
export type SodaxSuiHana = Pick<HanaClient, 'sui' | 'login' | 'on' | 'removeListener'> & Partial<Pick<HanaClient, 'prepareApproval' | 'testApp' | 'mainnetDemo' | 'mainnetDemoKnown'>>;

/** `hana.sui`'s own words while logged out or where Sui is off (web client/sui.ts). */
export const SUI_OFF_MESSAGE = 'Not logged in, or Sui isn’t on in this Journear Passport environment';

/** The words `hana.sui` uses for a network it doesn't take (web client/sui.ts). */
export const NETWORKS_MESSAGE = "network must be 'testnet' or 'mainnet'";

// On the plan's list of developer-facing texts.
/** Developer-facing: a node of another network than `network` ("grpcUrl is not a Sui testnet node"). */
export const grpcWrongNetwork = (network: SodaxSuiNetwork): string => `grpcUrl is not a Sui ${network} node`;

const isNetwork = (v: unknown): v is SodaxSuiNetwork => typeof v === 'string' && Object.hasOwn(SODAX_SUI_CHAINS, v);

/** `network` checked to be one Journear signs for, or a TypeError in `hana.sui`'s words. */
export function suiNetwork(v: unknown): SodaxSuiNetwork {
  if (!isNetwork(v)) throw new TypeError(NETWORKS_MESSAGE);
  return v;
}

/** The words hana.ethereum uses for an account that isn't the user's. */
export const NOT_OURS = 'The address is not the Journear Passport account';

/** Developer-facing: the transaction's `toJSON()` resolved something that isn't a string. */
export const TRANSACTION_JSON = 'transaction.toJSON() must resolve a string (Transaction JSON or base64 bytes)';

/** The user's Sui address and public key, or 4100 in `hana.sui`'s words (logged out, Sui off, or a vault with no key). */
export function suiAccount(hana: Pick<SodaxSuiHana, 'sui'>): { address: string; publicKey: Uint8Array } {
  const address = hana.sui.address;
  const publicKey = hana.sui.publicKey;
  if (address === null || publicKey === null) throw new HanaError(ErrorCode.unauthorized, SUI_OFF_MESSAGE);
  return { address, publicKey };
}

// ---- step 1: the bytes ----

/** The members of @mysten/sui's `Transaction` the path uses. */
export interface SuiTransactionLike {
  setSenderIfNotSet(sender: string): void;
  build(options: { client: never }): Promise<Uint8Array>;
}

/** A node client as the path uses it: what `Transaction#build` takes, and the network check. */
export interface SuiNodeClient {
  readonly core: { getChainIdentifier(): Promise<{ chainIdentifier: string }> };
}

/** The pieces of the app's @mysten/sui the path uses (sui-peer.ts loads them). */
export interface SuiLibrary {
  readonly Transaction: { from(serialized: string): SuiTransactionLike };
  readonly SuiGrpcClient: new (options: { network: SodaxSuiNetwork; baseUrl: string }) => SuiNodeClient;
}

/** The longest the node check, and a build against the node, may take: a node that never answers fails the call. */
export const SUI_NODE_TIMEOUT_MS = 20_000;
/** Developer-facing: the node check or a build didn't finish within SUI_NODE_TIMEOUT_MS (the next call tries again). */
export const SUI_NODE_TIMEOUT = 'The Sui node at grpcUrl did not answer in time';

/** `p`, or a -32603 SUI_NODE_TIMEOUT after SUI_NODE_TIMEOUT_MS (the request itself isn't stopped; its answer is dropped). */
export function inTime<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new HanaError(RpcCode.internal, SUI_NODE_TIMEOUT)), SUI_NODE_TIMEOUT_MS);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/**
 * A node of `network` at `grpcUrl`, checked once to be that network (its chain identifier) before it builds anything.
 * A node of another network stays refused; one that couldn't be reached or didn't answer in time is asked again on the
 * next call.
 */
export function suiNode(network: SodaxSuiNetwork, grpcUrl: string): (lib: SuiLibrary) => Promise<SuiNodeClient> {
  let checked: Promise<SuiNodeClient> | null = null;
  const wrong = grpcWrongNetwork(network);
  return (lib) => {
    checked ??= (async () => {
      const client = new lib.SuiGrpcClient({ network, baseUrl: grpcUrl });
      let chainIdentifier: string;
      try {
        ({ chainIdentifier } = await inTime(client.core.getChainIdentifier()));
      } catch (e) {
        // The node's own fault (unreachable, an error, too slow): developer-facing, its message kept; asked again next time.
        if (e instanceof HanaError) throw e;
        throw new HanaError(RpcCode.internal, e instanceof Error ? e.message : 'The Sui node could not be reached');
      }
      if (chainIdentifier !== SUI_CHAIN_IDENTIFIERS[network]) throw new HanaError(RpcCode.internal, wrong);
      return client;
    })();
    const attempt = checked;
    attempt.catch((e: unknown) => {
      if (checked === attempt && !(e instanceof HanaError && e.message === wrong)) checked = null;
    });
    return attempt;
  };
}

/**
 * The transaction's bytes: `serialized` (Transaction JSON, or base64 bytes) with sender `address` if unset, then built
 * against `client` (at most SUI_NODE_TIMEOUT_MS).
 */
export async function buildSuiTransaction(lib: SuiLibrary, client: SuiNodeClient, serialized: string, address: string): Promise<Uint8Array> {
  try {
    const tx = lib.Transaction.from(serialized);
    tx.setSenderIfNotSet(address);
    return Uint8Array.from(await inTime(tx.build({ client: client as never })));
  } catch (e) {
    if (e instanceof HanaError) throw e;
    // @mysten/sui's own error (a coin that isn't there, a node fault): developer-facing, its message kept.
    throw new HanaError(RpcCode.internal, e instanceof Error ? e.message : 'The Sui transaction could not be built');
  }
}

// ---- step 2: core's rule ----

/** Step 2 for a transaction: throws the vault's refusal (4100, its reason and words) for what the vault would refuse. */
export function checkSuiTransaction(bytes: Uint8Array, address: string, network: SodaxSuiNetwork): void {
  let data: ReturnType<typeof decodeSuiTransactionData>;
  try {
    data = decodeSuiTransactionData(bytes);
  } catch {
    return; // Malformed: the vault refuses it in its own words.
  }
  const checked = suiSendTransaction(data, address, network);
  if (!checked.ok) throw new HanaError(ErrorCode.unauthorized, checked.message, { reason: checked.reason, chain: 'sui' });
}

/** Step 2 for a personal message: throws the vault's refusal (4100, its reason and words) for what the vault would refuse. */
export function checkSuiMessage(bytes: Uint8Array, address: string): void {
  const checked = classifySuiMessage(bytes, address);
  if (!checked.ok) throw new HanaError(ErrorCode.unauthorized, checked.message, { reason: checked.reason, chain: 'sui' });
}

// ---- step 3: the vault ----

/** Whether a Sui serialized signature (0x00 ‖ signature ‖ public key, base64) is by `address`'s key. */
export function signedBy(signature: string, address: string): boolean {
  let bytes: Uint8Array;
  try {
    bytes = base64Decode(signature);
  } catch {
    return false;
  }
  return bytes.length === 97 && bytes[0] === 0 && suiAddress(bytes.subarray(65)) === address;
}

/** Steps 2 and 3 for built bytes from `address`: the rule, then `hana.sui.signTransaction`. */
export async function signSuiTransaction(hana: Pick<SodaxSuiHana, 'sui'>, network: SodaxSuiNetwork, address: string, bytes: Uint8Array): Promise<{ bytes: string; signature: string; digest: string }> {
  checkSuiTransaction(bytes, address, network);
  return hana.sui.signTransaction({ network, transaction: bytes });
}

/** Steps 2 and 3 for a personal message from `address`: the rule, then `hana.sui.signPersonalMessage`, synchronously. */
export function signSuiMessage(hana: Pick<SodaxSuiHana, 'sui'>, address: string, bytes: Uint8Array): Promise<SuiSignPersonalMessageResult> {
  checkSuiMessage(bytes, address);
  return hana.sui.signPersonalMessage({ message: bytes });
}

// ---- the three steps, for an app's transaction ----

/** What signSuiAppTransaction runs with. */
export interface SuiAppTransactionSteps {
  readonly hana: Pick<SodaxSuiHana, 'sui'>;
  readonly network: SodaxSuiNetwork;
  /** The user's address, as read before the request (the sender, and whose signature is returned). */
  readonly address: string;
  /** The app's transaction: its Transaction JSON (or base64 bytes), as `toJSON()` resolves it. */
  readonly toJSON: () => Promise<unknown>;
  /** The app's @mysten/sui (sui-peer.ts, or a test's). */
  readonly loadSui: () => Promise<SuiLibrary>;
  /** The node of `network`, checked (suiNode). */
  readonly node: (lib: SuiLibrary) => Promise<SuiNodeClient>;
  /** Run after every await: throws when the request may no longer go on (unregistered or disposed, another user, aborted). */
  readonly still: () => void;
  /** Aborting ends every wait before the vault at once, with its reason. */
  readonly signal?: AbortSignal;
}

/** What the vault signed, checked to be by the account asked for, and the node the bytes were built on. */
export interface SuiAppTransactionSigned {
  readonly signed: { readonly bytes: string; readonly signature: string; readonly digest: string };
  readonly client: SuiNodeClient;
}

/**
 * Steps 1 to 3 for an app's transaction from `address`: its JSON, the app's @mysten/sui, the node (checked to be the
 * network's), the build (sender `address` if unset), core's rule, then `hana.sui.signTransaction`, whose answer must be
 * exactly the built bytes signed by `address`'s key. `still()` runs after each await, the vault's included, so nothing
 * signed reaches a caller that is gone or a user who changed. Before the
 * vault, `signal` ends the wait at once; once the vault shows the request, its window is the user's to answer, and an
 * abort only drops the answer (`still()` after it). The caller opens the approval window before calling this, in its
 * click, and lets it go when this rejects.
 */
export async function signSuiAppTransaction(steps: SuiAppTransactionSteps): Promise<SuiAppTransactionSigned> {
  const { hana, network, address, still, signal } = steps;
  const serialized = await unlessAborted(steps.toJSON(), signal);
  still();
  if (typeof serialized !== 'string') throw new HanaError(RpcCode.invalidParams, TRANSACTION_JSON);
  const lib = await unlessAborted(steps.loadSui(), signal);
  still();
  const client = await unlessAborted(steps.node(lib), signal);
  still();
  const bytes = await unlessAborted(buildSuiTransaction(lib, client, serialized, address), signal);
  still();
  const signed = await signSuiTransaction(hana, network, address, bytes);
  still();
  // The vault signs with the session's key: a user switched meanwhile is not the account asked for. And the answer must
  // be exactly the bytes built here, its digest theirs, its signature valid under that key (core suiTransactionSignedBy).
  if (!suiTransactionSignedBy(signed, bytes, address)) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
  return { signed, client };
}
