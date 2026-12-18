// createSodaxSuiProvider: a Sodax `ISuiWalletProvider` (@sodax/types 2.4.0) over `hana.sui`, for apps that call
// @sodax/sdk themselves (an app on Sodax's wallet kit lists the wallet with registerSodaxSuiWallet instead):
//
//   const sui = createSodaxSuiProvider(hana, { network: 'testnet', grpcUrl });
//
// | Member | Behaviour |
// |---|---|
// | chainType | 'SUI' |
// | getWalletAddress() | `hana.login()` in the call (so from a click the sign-in window opens in it; at once if signed in), then the user's Sui address; 4100 where Sui is off |
// | signAndExecuteTxn(txn) | the wallet-list entry's `sui:signTransaction` path (sui-sign.ts signSuiAppTransaction): the approval window opens in the call, the app's transaction is built with its @mysten/sui on `grpcUrl` (sender: the user), core's rule, `hana.sui.signTransaction`. Then `executeTransaction` on `grpcUrl`. Returns the digest; an error naming it when the chain reports a failure |
// | viewContract(tx, package, module, function, args, typeArgs) | a read-only simulation on `grpcUrl` (the Move call added to the app's transaction, sender the user, checks off), as Sodax's own provider does it. Nothing is signed and no window opens |
// | getCoins(address, coinType) | `listCoins` on `grpcUrl` (10 coins), in Sodax's SuiPaginatedCoins shape |
// | dispose() | from then on every member refuses (4900). A request still running ends at once while it is being built, broadcast or read; one waiting on the approval window waits for the user's answer, which is then dropped (4900): nothing it signed is returned or broadcast |
//
// `grpcUrl` must be the network's: its chain identifier is checked once before the node is used (sui-sign.ts suiNode),
// and every node call has its own 20 s limit. @mysten/sui is the app's, loaded on first use (sui-peer.ts, through
// sui.ts): this module never names it, so its types stay out of the published declarations.
//
// Only a plain SUI send or a token send is signed: every Sodax action on Sui (a Move call into its asset manager or
// connection) is refused by the rule, and the window prepared for it closes at once.
//
// After every await the request is checked again: not disposed, and the same user as when it started. A request that
// fails at any step lets the approval window prepared for it go. A failure after the signature names the transaction
// (`data.digest`), since it may still land.
//
// The two result mappers (toSuiExecutionResult, toSuiPaginatedCoins) are written here, not imported: @sodax/types stays
// a type-only peer. test/sui-provider.test.ts checks them against @sodax/types' own.
import { ErrorCode, base64Decode } from '@hana-id/core';
import type { ApprovalTicket, HanaClient } from '@hana-id/web';
import { HanaError, RpcCode } from '@hana-id/web';
import type { ISuiWalletProvider, SuiExecutionResult, SuiPaginatedCoins, SuiTransaction } from '@sodax/types';
import { httpUrl, invalid, isObject, unlessAborted } from './http.ts';
import { NOT_OURS, SUI_OFF_MESSAGE, type SodaxSuiNetwork, type SuiLibrary, type SuiNodeClient, TRANSACTION_JSON, inTime, signSuiAppTransaction, suiNetwork, suiNode } from './sui-sign.ts';

export interface SodaxSuiProviderConfig {
  /**
   * The network the provider signs for: `'testnet'`, or `'mainnet'` for Journear's staff mainnet
   * demo. Journear Passport's vault refuses a mainnet request from any other app (4100 `mainnet_not_allowed`) before
   * any window; this entry never decides that.
   */
  network: SodaxSuiNetwork;
  /**
   * A Sui gRPC-Web endpoint of that network, e.g. `https://fullnode.testnet.sui.io:443`: the provider builds, executes
   * and simulates there. Checked once to be that network before it is used.
   */
  grpcUrl: string;
}

/** What the provider needs from the client (createHana). */
export type SodaxSuiProviderHana = Pick<HanaClient, 'sui' | 'login'> & Partial<Pick<HanaClient, 'prepareApproval' | 'testApp'>>;

/** `ISuiWalletProvider` and `dispose`. */
export type SodaxSuiProvider = ISuiWalletProvider & {
  /** Ends the provider: from then on every member refuses (4900). A request still running ends at once, but one waiting on the approval window gets the user's answer first, then refuses (4900) without returning or sending anything signed. Calling it again does nothing. */
  dispose(): void;
};

/** What the implementation gets besides the client: the app's @mysten/sui on first use (sui-peer.ts). */
export interface SodaxSuiProviderDeps {
  readonly loadSui: () => Promise<SuiLibrary>;
}

/** The node calls the provider makes besides building (@mysten/sui 2.x's core client). */
interface ProviderNode {
  readonly core: {
    executeTransaction(options: { transaction: Uint8Array; signatures: string[] }): Promise<unknown>;
    simulateTransaction(options: { transaction: unknown; include: { commandResults: true }; checksEnabled: false }): Promise<unknown>;
    listCoins(options: { owner: string; coinType: string; limit: number }): Promise<unknown>;
  };
}

/** A transaction as viewContract adds its Move call (@mysten/sui's Transaction). */
interface ViewTransaction {
  moveCall(input: { target: string; arguments: unknown[]; typeArguments: string[] }): unknown;
  setSenderIfNotSet(sender: string): void;
}

/** Developer-facing: the provider was disposed (as the Solana provider's). */
const DISPOSED = 'This Journear Passport provider was disposed';
const SIGN_SHAPE = 'signAndExecuteTxn takes a Sui transaction ({ toJSON() })';
const VIEW_SHAPE = 'viewContract takes (tx, packageId, module, functionName, args, typeArgs)';
const COINS_SHAPE = 'getCoins takes (address, coinType)';
/** Sodax's own provider asks for this many coins. */
export const SUI_GET_COINS_LIMIT = 10;

const malformed = (what: string): HanaError => new HanaError(RpcCode.internal, `The Sui node returned a malformed ${what}`);

/** A node call within SUI_NODE_TIMEOUT_MS; the node's own fault as -32603 with its message (developer-facing). */
async function nodeCall<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await inTime(f());
  } catch (e) {
    if (e instanceof HanaError) throw e;
    throw new HanaError(RpcCode.internal, e instanceof Error ? e.message : 'The Sui node could not be reached');
  }
}

/** `e` with `data.digest` added (a HanaError; anything else as it is). */
function withDigest(e: unknown, digest: string): unknown {
  if (!(e instanceof HanaError)) return e;
  return new HanaError(e.code, e.message, { ...(isObject(e.data) ? e.data : {}), digest });
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

/** `listCoins`' answer in Sodax's shape. `coinType` is the one asked for (the node reports the coin's whole type). */
export function toSuiPaginatedCoins(response: unknown, coinType: string): SuiPaginatedCoins {
  if (!isObject(response) || !Array.isArray(response.objects) || typeof response.hasNextPage !== 'boolean' || !(response.cursor === null || typeof response.cursor === 'string')) {
    throw malformed('coin list');
  }
  const data = response.objects.map((coin: unknown) => {
    if (!isObject(coin) || typeof coin.objectId !== 'string' || typeof coin.version !== 'string' || typeof coin.digest !== 'string' || typeof coin.balance !== 'string') throw malformed('coin list');
    return { balance: coin.balance, coinObjectId: coin.objectId, coinType, digest: coin.digest, version: coin.version };
  });
  return { data, hasNextPage: response.hasNextPage, nextCursor: response.cursor };
}

/** One simulated command's return values in Sodax's shape: `[bcsBytes, '']` each (the node gives bytes only). */
export function toSuiExecutionResult(command: unknown): SuiExecutionResult {
  if (!isObject(command) || !Array.isArray(command.returnValues)) throw malformed('simulation');
  return {
    returnValues: command.returnValues.map((value: unknown): [number[], string] => {
      if (!isObject(value) || !(value.bcs instanceof Uint8Array)) throw malformed('simulation');
      return [Array.from(value.bcs), ''];
    }),
  };
}

/** createSodaxSuiProvider, with the app's @mysten/sui given (sui.ts passes the real loader). */
export function createSuiProvider(hana: SodaxSuiProviderHana, config: SodaxSuiProviderConfig, deps: SodaxSuiProviderDeps): SodaxSuiProvider {
  if (!isObject(hana) || !isObject(hana.sui) || typeof hana.login !== 'function') throw new TypeError('createSodaxSuiProvider takes the Journear Passport client (createHana)');
  if (!isObject(config)) throw new TypeError('createSodaxSuiProvider takes { network, grpcUrl }');
  const network = suiNetwork(config.network);
  const grpcUrl = httpUrl(config.grpcUrl, 'grpcUrl', hana);
  const node = suiNode(network, grpcUrl);

  let live = true;
  const ended = new AbortController();
  const disposed = new HanaError(ErrorCode.disconnected, DISPOSED);
  const signal = ended.signal;

  const alive = (): void => {
    if (!live) throw disposed;
  };
  /** The user's Sui address, or 4100 in `hana.sui`'s words (logged out, or Sui off). The public key isn't needed here. */
  const userAddress = (): string => {
    const address = hana.sui.address;
    if (address === null) throw new HanaError(ErrorCode.unauthorized, SUI_OFF_MESSAGE);
    return address;
  };
  /** A wait that dispose() ends at once (every wait but the vault's: the window is the user's to answer). */
  const call = <T>(p: Promise<T>): Promise<T> => unlessAborted(p, signal);
  const prepare = (): ApprovalTicket | null => (typeof hana.prepareApproval === 'function' ? hana.prepareApproval() : null);
  const toJSONOf = (txn: unknown): (() => Promise<unknown>) => {
    if (!isObject(txn) || typeof txn.toJSON !== 'function') throw invalid(SIGN_SHAPE);
    const t = txn;
    return async () => (t.toJSON as () => unknown).call(t);
  };
  /** The app's @mysten/sui and the checked node, each wait ended by dispose(). */
  const nodeAndLib = async (): Promise<{ lib: SuiLibrary; client: SuiNodeClient }> => {
    const lib = await call(deps.loadSui());
    alive();
    const client = await call(node(lib));
    alive();
    return { lib, client };
  };

  const signAndExecuteTxn = (txn: SuiTransaction): Promise<string> => {
    let address: string;
    let toJSON: () => Promise<unknown>;
    try {
      alive();
      toJSON = toJSONOf(txn);
      address = userAddress();
    } catch (e) {
      return Promise.reject(e);
    }
    // In the caller's click, before any await: the approval window opens now (building the bytes needs awaits).
    const ticket = prepare();
    // After every await: not disposed, the user who started the request.
    const still = (): void => {
      alive();
      if (userAddress() !== address) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
    };
    const run = (async () => {
      const { signed, client } = await signSuiAppTransaction({ hana, network, address, toJSON, loadSui: deps.loadSui, node, still, signal });
      const { digest } = signed;
      try {
        const result = await call(nodeCall(() => (client as unknown as ProviderNode).core.executeTransaction({ transaction: base64Decode(signed.bytes), signatures: [signed.signature] })));
        still();
        const tx = isObject(result) ? (result.Transaction ?? result.FailedTransaction) : undefined;
        if (!isObject(tx) || typeof tx.digest !== 'string' || !isObject(tx.status) || typeof tx.status.success !== 'boolean') throw malformed('transaction result');
        if (tx.digest !== digest) throw new HanaError(RpcCode.internal, 'The Sui node reported another transaction');
        if (!tx.status.success) {
          const error = isObject(tx.status.error) && typeof tx.status.error.message === 'string' ? tx.status.error.message.slice(0, 1024) : 'unknown error';
          throw new HanaError(RpcCode.internal, `Sui transaction ${digest} failed on chain: ${error}`);
        }
      } catch (e) {
        throw withDigest(e, digest);
      }
      return digest;
    })();
    run.catch(() => ticket?.cancel());
    return run;
  };

  const viewContract = async (tx: SuiTransaction, packageId: string, module: string, functionName: string, args: unknown[], typeArgs: string[] = []): Promise<SuiExecutionResult> => {
    alive();
    const toJSON = toJSONOf(tx);
    if (typeof packageId !== 'string' || typeof module !== 'string' || typeof functionName !== 'string' || !Array.isArray(args) || !isStrings(typeArgs)) throw invalid(VIEW_SHAPE);
    // The user as sender, as Sodax's own provider simulates; nothing is signed.
    const address = userAddress();
    const serialized = await call(toJSON());
    alive();
    if (typeof serialized !== 'string') throw invalid(TRANSACTION_JSON);
    const { lib, client } = await nodeAndLib();
    let view: ViewTransaction;
    try {
      view = lib.Transaction.from(serialized) as unknown as ViewTransaction;
      view.moveCall({ target: `${packageId}::${module}::${functionName}`, arguments: args, typeArguments: typeArgs });
      view.setSenderIfNotSet(address);
    } catch (e) {
      // @mysten/sui's own words (a bad target or argument): developer-facing.
      throw invalid(e instanceof Error ? e.message : VIEW_SHAPE);
    }
    // `checksEnabled: false`, as Sodax's provider (devInspect's behaviour): a public non-entry function, with no gas coin.
    const result = await call(nodeCall(() => (client as unknown as ProviderNode).core.simulateTransaction({ transaction: view, include: { commandResults: true }, checksEnabled: false })));
    alive();
    const command = isObject(result) && Array.isArray(result.commandResults) ? result.commandResults[0] : undefined;
    if (command === undefined) throw new HanaError(RpcCode.internal, 'The Sui simulation returned no values');
    return toSuiExecutionResult(command);
  };

  const getCoins = async (address: string, token: string): Promise<SuiPaginatedCoins> => {
    alive();
    if (typeof address !== 'string' || address.length === 0 || typeof token !== 'string' || token.length === 0) throw invalid(COINS_SHAPE);
    const { client } = await nodeAndLib();
    const response = await call(nodeCall(() => (client as unknown as ProviderNode).core.listCoins({ owner: address, coinType: token, limit: SUI_GET_COINS_LIMIT })));
    alive();
    return toSuiPaginatedCoins(response, token);
  };

  return Object.freeze({
    chainType: 'SUI' as const,
    // Not async up to hana.login(), so a call from a click keeps the browser's user activation.
    getWalletAddress: (): Promise<string> => {
      try {
        alive();
      } catch (e) {
        return Promise.reject(e);
      }
      return hana.login().then(() => {
        alive();
        return userAddress();
      });
    },
    signAndExecuteTxn,
    viewContract,
    getCoins,
    dispose: (): void => {
      if (!live) return;
      live = false;
      ended.abort(disposed);
    },
  });
}
