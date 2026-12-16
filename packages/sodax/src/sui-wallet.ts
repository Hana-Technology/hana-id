// The Sui wallet-list entry: Journear Passport as a Wallet Standard wallet, for Sodax's wallet kit (and any app on
// @mysten/dapp-kit). `@hana-id/sodax/sui` exports it as `registerSodaxSuiWallet`; this module is the implementation,
// with the app's @mysten/sui and the page passed in (the tests' seam).
//
// What it offers, and nothing else:
//
// | Feature | What it does |
// |---|---|
// | standard:connect | `hana.login()` in the click (at once when signed in), then the user's Sui account. `silent: true` opens nothing: the account when signed in, else none. Refused (4100, hana.sui's own words) where Sui is off |
// | standard:disconnect | forgets the account in this list only; the user stays signed in (`hana.logout()` signs out) |
// | standard:events | `change` when the account changes: connect, disconnect, sign-out, another user |
// | sui:signTransaction 2.0.0 | the approval window opens in the click; the app's transaction (JSON) is built into bytes with the app's @mysten/sui against `grpcUrl`; core's own rule (the vault's) runs on those bytes, so a transaction the vault would refuse is refused here with its reason and words, closing the window; then `hana.sui.signTransaction`, where the vault decides again and the user approves |
// | sui:signPersonalMessage 1.1.0 | `hana.sui.signPersonalMessage` (readable text only, the vault's rule) |
//
// Left out on purpose: `sui:signAndExecuteTransaction` (Journear only signs; the app sends), the older `…Block`
// features, `sui:getCapabilities`. So every Sodax action on Sui (a Move call into Sodax's programs) is refused by the
// vault's rule in its existing words; only a plain SUI send and a token send in the one shape are signed.
//
// After `unregister` the wallet object refuses every feature (4200), whoever still holds it: a script on the page can
// keep the object, and one that listened to the register event first can hold an unregister of its own.
import {
  ErrorCode,
  SUI_REFUSALS,
  SUI_TESTNET_CHAIN_IDENTIFIER,
  type SuiTransactionRefusalReason,
  decodeSuiTransactionData,
  suiTransaction,
} from '@hana-id/core';
import type { ApprovalTicket, HanaClient, SuiSignTransactionParams } from '@hana-id/web';
import { HanaError, HANA_ID_NAME, RpcCode } from '@hana-id/web';
import { httpUrl, invalid, isObject } from './http.ts';
import type { MystenSui } from './sui-peer.ts';
import {
  STANDARD_WALLET_ICON,
  type StandardIdentifier,
  type StandardWallet,
  type StandardWalletAccount,
  type StandardWalletWindow,
  registerStandardWallet,
} from './wallet-standard.ts';

/** The Sui networks Journear Passport signs for: `'testnet'` only, for now. */
export type SodaxSuiNetwork = SuiSignTransactionParams['network'];

/** Each network's Wallet Standard chain id, as a Sui wallet list matches it. */
export const SODAX_SUI_CHAINS: Readonly<Record<SodaxSuiNetwork, `sui:${SodaxSuiNetwork}`>> = Object.freeze({ testnet: 'sui:testnet' });

/** Each network's chain identifier (its genesis checkpoint digest), as a node reports it. */
const CHAIN_IDENTIFIERS: Readonly<Record<SodaxSuiNetwork, string>> = Object.freeze({ testnet: SUI_TESTNET_CHAIN_IDENTIFIER });

export interface SodaxSuiWalletConfig {
  /** The network the wallet signs for: `'testnet'` only, for now. */
  network: SodaxSuiNetwork;
  /**
   * A Sui gRPC (gRPC-Web) endpoint of that network, e.g. `https://fullnode.testnet.sui.io:443`. The wallet builds the
   * app's transaction there (its objects and gas). Checked to be that network before the first transaction is built.
   */
  grpcUrl: string;
}

/** What the wallet needs from the client (createHana): `hana.sui`, sign-in and the account events. */
export type SodaxSuiHana = Pick<HanaClient, 'sui' | 'login' | 'on' | 'off'> & Partial<Pick<HanaClient, 'prepareApproval' | 'testApp'>>;

export interface SodaxSuiWalletRegistration {
  /** The registered wallet (the object every Wallet Standard list on the page holds). */
  readonly wallet: StandardWallet;
  /**
   * Takes the wallet out of every list it joined and stops it joining new ones; from then on it refuses every request,
   * whoever still holds it. Never throws (an app's own unregister that throws is logged). Again does nothing.
   */
  unregister(): void;
}

/** What the implementation is handed besides the client: the app's @mysten/sui, and the page. */
export interface SuiWalletDeps {
  loadSui(): Promise<MystenSui>;
  window: StandardWalletWindow | undefined;
}

const CONNECT = 'standard:connect';
const DISCONNECT = 'standard:disconnect';
const EVENTS = 'standard:events';
const SIGN_TRANSACTION = 'sui:signTransaction';
const SIGN_PERSONAL_MESSAGE = 'sui:signPersonalMessage';
const ACCOUNT_FEATURES: readonly StandardIdentifier[] = Object.freeze([SIGN_TRANSACTION, SIGN_PERSONAL_MESSAGE]);

/** hana.sui's own words for "no Sui account here" (packages/web/src/client/sui.ts). */
export const SUI_NOT_READY = 'Not logged in, or Sui isn’t on in this Journear Passport environment';
/** The developer's error for a node of another network. */
export const SUI_GRPC_WRONG_NETWORK = 'grpcUrl is not a Sui testnet node';

const notReady = (): HanaError => new HanaError(ErrorCode.unauthorized, SUI_NOT_READY);
/** After unregister: the wallet answers nothing. */
const gone = (): HanaError => new HanaError(ErrorCode.unsupportedMethod, 'Unsupported method');
/** A refusal in the vault's reason and words (core's tables), as hana.sui.tokenSend throws one. */
const refused = (reason: SuiTransactionRefusalReason, message: string): HanaError => new HanaError(ErrorCode.unauthorized, message, { reason, chain: 'sui' });
const otherSender = (): HanaError => refused('sui_other_sender', SUI_REFUSALS.sui_other_sender);
const otherNetwork = (): HanaError => refused('sui_other_network', SUI_REFUSALS.sui_other_network);
const asInternal = (e: unknown): HanaError => (e instanceof HanaError ? e : new HanaError(RpcCode.internal, e instanceof Error ? e.message : 'Sui error'));

type ChangeListener = (properties: { accounts?: readonly StandardWalletAccount[] }) => void;

/** A Sui gRPC client as the wallet uses it: what `Transaction#build` takes, and the network check. */
interface WalletClient {
  core: { getChainIdentifier(): Promise<{ chainIdentifier: string }> };
}

export function createSodaxSuiWallet(hana: SodaxSuiHana, config: SodaxSuiWalletConfig, deps: SuiWalletDeps): SodaxSuiWalletRegistration {
  if (!isObject(hana) || !isObject(hana.sui) || typeof hana.login !== 'function' || typeof hana.on !== 'function' || typeof hana.off !== 'function') {
    throw new TypeError('registerSodaxSuiWallet takes the Journear Passport client (createHana)');
  }
  if (!isObject(config)) throw new TypeError('registerSodaxSuiWallet takes { network, grpcUrl }');
  if (config.network !== 'testnet') throw new TypeError("network must be 'testnet'");
  const network: SodaxSuiNetwork = config.network;
  const grpcUrl = httpUrl(config.grpcUrl, 'grpcUrl', hana);
  const target = deps.window;
  if (target === undefined) throw new TypeError('registerSodaxSuiWallet runs in a browser page');
  const chain = SODAX_SUI_CHAINS[network];
  const sui = hana.sui;

  let closed = false;
  let account: StandardWalletAccount | null = null;
  const listeners = new Set<ChangeListener>();

  /** The signed-in user's account, or null (logged out, Sui off, or a vault that reports no Sui key). */
  const userAccount = (): StandardWalletAccount | null => {
    const address = sui.address;
    const publicKey = sui.publicKey;
    if (address === null || publicKey === null) return null;
    return Object.freeze({ address, publicKey, chains: Object.freeze([chain]), features: ACCOUNT_FEATURES });
  };

  const emitChange = (): void => {
    const accounts = account === null ? [] : [account];
    for (const listener of [...listeners]) {
      try {
        listener({ accounts });
      } catch (e) {
        console.warn('Journear Passport: a Sui wallet change listener threw', e);
      }
    }
  };

  /** Sign-out, another user: a connected list follows the client. */
  const onAccountsChanged = (): void => {
    if (closed || account === null) return;
    const next = userAccount();
    if (next?.address === account.address) return;
    account = next;
    emitChange();
  };
  hana.on('accountsChanged', onAccountsChanged);

  /** The account a request names, if it is the connected one and still the signed-in user's; else the refusal. */
  const mine = (named: unknown): string => {
    const address = isObject(named) && typeof named.address === 'string' ? named.address : null;
    if (account === null || address !== account.address || sui.address !== address) throw otherSender();
    return address;
  };

  // The node, checked once to be the network's (a node that can't be reached is asked again next time).
  let client: Promise<WalletClient> | null = null;
  const nodeClient = (lib: MystenSui): Promise<WalletClient> => {
    client ??= (async () => {
      const c = new lib.SuiGrpcClient({ network, baseUrl: grpcUrl }) as unknown as WalletClient;
      const { chainIdentifier } = await c.core.getChainIdentifier();
      if (chainIdentifier !== CHAIN_IDENTIFIERS[network]) throw new HanaError(RpcCode.internal, SUI_GRPC_WRONG_NETWORK, { reason: 'sui_grpc_wrong_network' });
      return c;
    })();
    const attempt = client;
    attempt.catch((e: unknown) => {
      if (client === attempt && !(e instanceof HanaError && e.message === SUI_GRPC_WRONG_NETWORK)) client = null;
    });
    return attempt;
  };

  const connect = async (input?: { silent?: boolean }): Promise<{ accounts: readonly StandardWalletAccount[] }> => {
    if (closed) throw gone();
    if (isObject(input) && input.silent === true) {
      // Opens nothing: the account when the user is signed in here, else none.
      const now = userAccount();
      if (now !== null && now.address !== account?.address) {
        account = now;
        emitChange();
      }
      return { accounts: account === null ? [] : [account] };
    }
    // In the click: a sign-in window opens now, or this resolves at once when signed in.
    await hana.login();
    if (closed) throw gone();
    const now = userAccount();
    if (now === null) throw notReady();
    if (now.address !== account?.address) {
      account = now;
      emitChange();
    }
    return { accounts: [account as StandardWalletAccount] };
  };

  const disconnect = async (): Promise<void> => {
    if (closed) throw gone();
    if (account === null) return;
    account = null;
    emitChange();
  };

  const on = (event: unknown, listener: unknown): (() => void) => {
    if (closed || event !== 'change' || typeof listener !== 'function') return () => {};
    const l = listener as ChangeListener;
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };

  const signTransaction = (input: unknown): Promise<{ bytes: string; signature: string }> => {
    let address: string;
    let toJSON: () => unknown;
    let signal: AbortSignal | undefined;
    try {
      if (closed) throw gone();
      if (!isObject(input) || !isObject(input.transaction) || typeof input.transaction.toJSON !== 'function') throw invalid('signTransaction takes { transaction, account, chain }');
      if (input.chain !== chain) throw otherNetwork();
      address = mine(input.account);
      const t = input.transaction;
      toJSON = () => (t.toJSON as () => unknown).call(t);
      signal = input.signal instanceof AbortSignal ? input.signal : undefined;
      signal?.throwIfAborted();
    } catch (e) {
      return Promise.reject(e);
    }
    // In the caller's click, before any await: the approval window opens now (D99, as the EVM provider does).
    const ticket: ApprovalTicket | null = typeof hana.prepareApproval === 'function' ? hana.prepareApproval() : null;
    const run = (async () => {
      const json = await toJSON();
      if (typeof json !== 'string') throw invalid('signTransaction takes { transaction, account, chain }');
      const lib = await deps.loadSui();
      let bytes: Uint8Array;
      try {
        const node = await nodeClient(lib);
        const tx = lib.Transaction.from(json);
        tx.setSenderIfNotSet(address);
        bytes = await tx.build({ client: node as unknown as Parameters<typeof tx.build>[0] extends infer O ? O extends { client?: infer C } ? C : never : never });
      } catch (e) {
        throw asInternal(e);
      }
      if (closed) throw gone();
      // Still this user's (a sign-out or another user while the transaction was built is refused).
      if (account?.address !== address || sui.address !== address) throw otherSender();
      // Core's own rule, the one the vault runs: a transaction the vault would refuse is refused here, in its words.
      // Bytes that don't decode go to the vault, which refuses them in its own.
      let decoded: ReturnType<typeof decodeSuiTransactionData> | null = null;
      try {
        decoded = decodeSuiTransactionData(bytes);
      } catch {
        decoded = null;
      }
      if (decoded !== null) {
        const rule = suiTransaction(decoded, address);
        if (!rule.ok) throw refused(rule.reason, rule.message);
      }
      signal?.throwIfAborted();
      // The vault decides again, shows the window and signs.
      const signed = await sui.signTransaction({ network, transaction: bytes });
      return { bytes: signed.bytes, signature: signed.signature };
    })();
    // A request that fails before the vault claims the window closes it (one the vault claimed is the vault's).
    run.catch(() => ticket?.cancel());
    return run;
  };

  const signPersonalMessage = async (input: unknown): Promise<{ bytes: string; signature: string }> => {
    if (closed) throw gone();
    if (!isObject(input) || !(input.message instanceof Uint8Array)) throw invalid('signPersonalMessage takes { message }');
    mine(input.account);
    const message = Uint8Array.from(input.message);
    return sui.signPersonalMessage({ message });
  };

  const features = Object.freeze({
    [CONNECT]: Object.freeze({ version: '1.0.0', connect }),
    [DISCONNECT]: Object.freeze({ version: '1.0.0', disconnect }),
    [EVENTS]: Object.freeze({ version: '1.0.0', on }),
    [SIGN_TRANSACTION]: Object.freeze({ version: '2.0.0', signTransaction }),
    [SIGN_PERSONAL_MESSAGE]: Object.freeze({ version: '1.1.0', signPersonalMessage }),
  });

  const wallet: StandardWallet = Object.freeze({
    version: '1.0.0' as const,
    name: HANA_ID_NAME,
    icon: STANDARD_WALLET_ICON,
    chains: Object.freeze([chain]),
    features,
    get accounts(): readonly StandardWalletAccount[] {
      return account === null ? [] : [account];
    },
  });

  const leave = registerStandardWallet(wallet, target);
  const unregister = (): void => {
    if (closed) return;
    closed = true;
    hana.off('accountsChanged', onAccountsChanged);
    if (account !== null) {
      account = null;
      emitChange();
    }
    listeners.clear();
    try {
      leave();
    } catch (e) {
      // A page's own unregister that throws must not break the partner's cleanup; the wallet is closed either way.
      console.warn('Journear Passport: a wallet list threw while the Sui wallet was unregistered', e);
    }
  };
  return Object.freeze({ wallet, unregister });
}
