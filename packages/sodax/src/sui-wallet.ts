// registerSodaxSuiWallet: Journear Passport in a page's Sui wallet lists (Wallet Standard), for Sodax's wallet kit
// (`@mysten/dapp-kit-react`, which lists every registered wallet with `standard:connect`, `standard:events` and
// `sui:signTransaction` that declares the app's network in `chains`) and any other Sui wallet list on the page.
//
//   const { wallet, unregister } = registerSodaxSuiWallet(hana, { network: 'testnet', grpcUrl });
//
// | Feature | Behaviour |
// |---|---|
// | standard:connect | `hana.login()` in the call (so from a click the sign-in window opens in it; at once if signed in), then the user's Sui account (address and public key). `silent: true` opens nothing: the account if signed in, else none. Sui off: 4100 in `hana.sui`'s words |
// | standard:disconnect | forgets the account in this list only (the user stays signed in; `hana.logout()` signs out) |
// | standard:events | `change` with the new `accounts` when the user signs out or another user signs in, or on connect and disconnect |
// | sui:signTransaction 2.0.0 | one transaction from the connected account, on this network. The approval window opens in the call (`hana.prepareApproval()`), since building the bytes needs an await; the app's transaction JSON is built with the app's @mysten/sui against `grpcUrl` (sender: the user); core's rule; then `hana.sui.signTransaction`, where the vault decides again. Returns `{ bytes, signature }`. A refusal closes the prepared window |
// | sui:signPersonalMessage 1.1.0 | one message from the connected account: core's message rule, then `hana.sui.signPersonalMessage`. Returns `{ bytes, signature }` |
//
// Left out on purpose: `sui:signAndExecuteTransaction` (Journear only signs; the app sends through its own client), the
// older `…Block` features and `sui:getCapabilities`. Journear signs only a plain SUI send or a token send, so every
// Sodax action on Sui (a Move call into its asset manager or connection) is refused by the rule; the prepared window
// opens and closes at once, and nothing is signed.
//
// Registering hands the wallet object to every script on the page, so `unregister` is the boundary: after it, every
// feature refuses (4900) and `accounts` is empty, whoever still holds the object or registered it elsewhere.
//
// The Wallet Standard types below are written out (no Sui or Wallet Standard package at run time or in the published
// declarations); test/sui-wallet.test.ts checks they fit `@mysten/wallet-standard`.
import { ErrorCode, SUI_REFUSALS } from '@hana-id/core';
import type { ApprovalTicket, HanaAddresses } from '@hana-id/web';
import { HANA_ID_NAME, HanaError, RpcCode } from '@hana-id/web';
import { httpUrl } from './http.ts';
import {
  SODAX_SUI_CHAINS,
  type SodaxSuiHana,
  type SodaxSuiNetwork,
  type SuiLibrary,
  buildSuiTransaction,
  signSuiMessage,
  signSuiTransaction,
  signedBy,
  suiAccount,
  suiNetwork,
  suiNode,
} from './sui-sign.ts';
import { STANDARD_WALLET_ICON, type StandardIdentifier, type StandardWallet, type StandardWalletAccount, type StandardWalletIcon, type StandardWalletWindow, registerStandardWallet } from './wallet-standard.ts';

/** `sui:signTransaction`'s and `sui:signPersonalMessage`'s input account, as an app passes it back. */
type InputAccount = Pick<StandardWalletAccount, 'address'>;

/** `sui:signTransaction`'s input (`@mysten/wallet-standard` `SuiSignTransactionInput`). */
export interface SodaxSuiSignTransactionInput {
  /** The app's transaction: `toJSON()` resolves its Transaction JSON (or its base64 bytes). */
  readonly transaction: { toJSON(): Promise<string> };
  readonly account: InputAccount;
  readonly chain: StandardIdentifier;
  /**
   * Aborting rejects the call: at once while the transaction is being built (the approval window prepared for it
   * closes), and once the window shows it, when the user answers (the result is then dropped, not returned).
   */
  readonly signal?: AbortSignal;
}

/** `sui:signPersonalMessage`'s input (`SuiSignPersonalMessageInput`). */
export interface SodaxSuiSignPersonalMessageInput {
  readonly message: Uint8Array;
  readonly account: InputAccount;
  readonly chain?: StandardIdentifier;
}

/** What both signing features return: base64 bytes and Sui's serialized signature (base64). */
export interface SodaxSuiSigned {
  readonly bytes: string;
  readonly signature: string;
}

/** The features Journear Passport's Sui wallet offers, in the Wallet Standard's shapes. */
export type SodaxSuiWalletFeatures = {
  readonly 'standard:connect': {
    readonly version: '1.0.0';
    readonly connect: (input?: { readonly silent?: boolean }) => Promise<{ readonly accounts: readonly StandardWalletAccount[] }>;
  };
  readonly 'standard:disconnect': { readonly version: '1.0.0'; readonly disconnect: () => Promise<void> };
  readonly 'standard:events': {
    readonly version: '1.0.0';
    readonly on: (event: 'change', listener: (properties: { readonly accounts?: readonly StandardWalletAccount[] }) => void) => () => void;
  };
  readonly 'sui:signTransaction': { readonly version: '2.0.0'; readonly signTransaction: (input: SodaxSuiSignTransactionInput) => Promise<SodaxSuiSigned> };
  readonly 'sui:signPersonalMessage': { readonly version: '1.1.0'; readonly signPersonalMessage: (input: SodaxSuiSignPersonalMessageInput) => Promise<SodaxSuiSigned> };
};

/** Journear Passport's Sui wallet, as registered. */
export interface SodaxSuiStandardWallet extends StandardWallet {
  readonly name: string;
  readonly icon: StandardWalletIcon;
  readonly chains: readonly `sui:${SodaxSuiNetwork}`[];
  readonly features: SodaxSuiWalletFeatures;
}

export interface SodaxSuiWalletConfig {
  /** The network the wallet signs for: `'testnet'`, the only one Journear signs Sui transactions for, for now. */
  network: SodaxSuiNetwork;
  /**
   * A Sui gRPC-Web endpoint of that network, e.g. `https://fullnode.testnet.sui.io:443`: the wallet builds the app's
   * transaction there (its objects and gas). Checked once to be that network before it builds anything.
   */
  grpcUrl: string;
}

export interface SodaxSuiWalletRegistration {
  /** The registered wallet (the object every wallet list on the page holds). */
  readonly wallet: SodaxSuiStandardWallet;
  /** Takes the wallet out of every list it joined; from then on each of its features refuses. Calling it again does nothing. */
  readonly unregister: () => void;
}

/** What the implementation gets besides the client: the app's @mysten/sui on first use (sui-peer.ts), and the page. */
export interface SodaxSuiWalletDeps {
  readonly loadSui: () => Promise<SuiLibrary>;
  readonly window: StandardWalletWindow | undefined;
}

const ACCOUNT_FEATURES = Object.freeze(['sui:signTransaction', 'sui:signPersonalMessage'] as const);

/** Developer-facing: the wallet was unregistered (as the Solana entry's). */
const UNREGISTERED = 'This Journear Passport wallet was unregistered';
/** The words hana.ethereum uses for an account that isn't the user's (as the Solana entry's). */
const NOT_OURS = 'The address is not the Journear Passport account';
/** Developer-facing: a `sui:signTransaction` input of the wrong shape. */
const SIGN_TRANSACTION_SHAPE = 'signTransaction takes { transaction, account, chain }';
/** Developer-facing: the transaction's `toJSON()` resolved something that isn't a string. */
const TRANSACTION_JSON = 'transaction.toJSON() must resolve a string (Transaction JSON or base64 bytes)';
/** Developer-facing: the Wallet Standard message is bytes only (hana.sui also takes text; this path doesn't). */
const MESSAGE_BYTES = 'message must be bytes (a Uint8Array)';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** registerSodaxSuiWallet, with the app's @mysten/sui and the page given (sui.ts passes the real ones). */
export function createSodaxSuiWallet(hana: SodaxSuiHana, config: SodaxSuiWalletConfig, deps: SodaxSuiWalletDeps): SodaxSuiWalletRegistration {
  if (!isObject(hana) || !isObject(hana.sui) || typeof hana.login !== 'function' || typeof hana.on !== 'function' || typeof hana.removeListener !== 'function') {
    throw new TypeError('registerSodaxSuiWallet takes the Journear Passport client (createHana)');
  }
  if (!isObject(config)) throw new TypeError('registerSodaxSuiWallet takes { network, grpcUrl }');
  const network = suiNetwork(config.network);
  const grpcUrl = httpUrl(config.grpcUrl, 'grpcUrl', hana);
  const target = deps.window;
  if (!isObject(target) || typeof target.dispatchEvent !== 'function') throw new TypeError('registerSodaxSuiWallet needs a browser window');
  const chain = SODAX_SUI_CHAINS[network];
  const chains = Object.freeze([chain]);
  const node = suiNode(network, grpcUrl);

  let live = true;
  /** Whether this list entry holds the account (connect, until disconnect or sign-out). */
  let connected = false;
  /** The account object for the current address (the same object while the address stays, as wallet lists compare it). */
  let account: StandardWalletAccount | null = null;
  /** What `change` last reported (or connect returned): the account or none. */
  let reported: StandardWalletAccount | null = null;
  const listeners = new Set<(properties: { readonly accounts: readonly StandardWalletAccount[] }) => void>();

  const accountFor = (address: string, key: Uint8Array): StandardWalletAccount => {
    if (account?.address === address) return account;
    const publicKey = Uint8Array.from(key);
    account = Object.freeze({
      address,
      get publicKey() {
        return publicKey.slice();
      },
      chains,
      features: ACCOUNT_FEATURES,
    });
    return account;
  };

  const current = (): StandardWalletAccount | null => {
    if (!live || !connected) return null;
    const address = hana.sui.address;
    const key = hana.sui.publicKey;
    return address === null || key === null ? null : accountFor(address, key);
  };

  const accounts = (): readonly StandardWalletAccount[] => {
    const a = current();
    return a === null ? [] : [a];
  };

  /** Emits `change` when the reported account changed; each listener runs even if one before it throws. */
  const report = (): void => {
    const now = current();
    if (now === reported) return;
    reported = now;
    const properties = Object.freeze({ accounts: now === null ? [] : [now] });
    for (const l of [...listeners]) {
      try {
        l(properties);
      } catch (e) {
        setTimeout(() => {
          throw e;
        }, 0);
      }
    }
  };

  const onAccounts = (addresses: HanaAddresses | null): void => {
    if (addresses === null || addresses.sui === undefined) connected = false;
    report();
  };
  hana.on('accountsChanged', onAccounts);

  const alive = (): void => {
    if (!live) throw new HanaError(ErrorCode.disconnected, UNREGISTERED);
  };

  /** The connected account, which `input` must name, or 4100. */
  const ours = (input: unknown): string => {
    const { address } = suiAccount(hana);
    const named = isObject(input) && isObject(input.account) ? input.account.address : undefined;
    if (!connected || named !== address) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
    return address;
  };

  const connect = async (input?: { readonly silent?: boolean }): Promise<{ readonly accounts: readonly StandardWalletAccount[] }> => {
    alive();
    if (isObject(input) && input.silent === true) {
      if (hana.sui.address !== null && hana.sui.publicKey !== null) connected = true;
    } else {
      // In the call, before any await: from a click the sign-in window opens in it.
      await hana.login();
      alive();
      suiAccount(hana);
      connected = true;
    }
    report();
    return { accounts: accounts() };
  };

  const disconnect = async (): Promise<void> => {
    alive();
    connected = false;
    report();
  };

  const on = (event: 'change', listener: (properties: { readonly accounts?: readonly StandardWalletAccount[] }) => void): (() => void) => {
    if (!live || event !== 'change' || typeof listener !== 'function') return () => {};
    const l = (p: { readonly accounts: readonly StandardWalletAccount[] }) => listener(p);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };

  const signTransaction = (input: SodaxSuiSignTransactionInput): Promise<SodaxSuiSigned> => {
    let address: string;
    let toJSON: () => Promise<unknown>;
    let signal: AbortSignal | undefined;
    try {
      alive();
      if (!isObject(input) || !isObject(input.transaction) || typeof input.transaction.toJSON !== 'function') throw new HanaError(RpcCode.invalidParams, SIGN_TRANSACTION_SHAPE);
      address = ours(input);
      if (input.chain !== chain) throw new HanaError(ErrorCode.unauthorized, SUI_REFUSALS.sui_other_network, { reason: 'sui_other_network', chain: 'sui' });
      const t = input.transaction;
      toJSON = async () => (t.toJSON as () => unknown).call(t);
      signal = input.signal instanceof AbortSignal ? input.signal : undefined;
      signal?.throwIfAborted();
    } catch (e) {
      return Promise.reject(e);
    }
    // In the caller's click, before any await: the approval window opens now (as the EVM provider's sendTransaction).
    const ticket: ApprovalTicket | null = typeof hana.prepareApproval === 'function' ? hana.prepareApproval() : null;
    // After every await: still registered, still the connected account (an unregister, a disconnect, a sign-out or
    // another user meanwhile is refused), not aborted. So no script gets a signed result after any of those.
    const still = (): void => {
      alive();
      if (ours(input) !== address) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
      signal?.throwIfAborted();
    };
    // Before the vault, an abort ends the wait at once (and the window prepared for it closes). Once the vault shows the
    // request, its window is the user's to answer: an abort then only drops the result (`still()` after it).
    const unlessAborted = <T>(p: Promise<T>): Promise<T> => {
      if (signal === undefined) return p;
      const s = signal;
      let onAbort: () => void = () => {};
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(s.reason);
        s.addEventListener('abort', onAbort, { once: true });
      });
      return Promise.race([p, aborted]).finally(() => s.removeEventListener('abort', onAbort));
    };
    const run = (async (): Promise<SodaxSuiSigned> => {
      const serialized = await unlessAborted(toJSON());
      still();
      if (typeof serialized !== 'string') throw new HanaError(RpcCode.invalidParams, TRANSACTION_JSON);
      const lib = await unlessAborted(deps.loadSui());
      still();
      const client = await unlessAborted(node(lib));
      still();
      const bytes = await unlessAborted(buildSuiTransaction(lib, client, serialized, address));
      still();
      const signed = await signSuiTransaction(hana, network, address, bytes);
      still();
      // The vault signs with the session's key: a user switched meanwhile is not the account asked for.
      if (!signedBy(signed.signature, address)) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
      return { bytes: signed.bytes, signature: signed.signature };
    })();
    // A request that fails before the vault claims the window closes it (one the vault claimed is the vault's to close).
    run.catch(() => ticket?.cancel());
    return run;
  };

  const signPersonalMessage = async (input: SodaxSuiSignPersonalMessageInput): Promise<SodaxSuiSigned> => {
    alive();
    const address = ours(input);
    const { message } = input;
    if (!(message instanceof Uint8Array)) throw new HanaError(RpcCode.invalidParams, MESSAGE_BYTES);
    // No await before this call: the rule, then the vault's request, in the caller's click.
    const r = await signSuiMessage(hana, address, Uint8Array.from(message));
    // After the await: still registered and still the connected account, as signTransaction checks.
    alive();
    if (ours(input) !== address || !signedBy(r.signature, address)) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
    return { bytes: r.bytes, signature: r.signature };
  };

  const features: SodaxSuiWalletFeatures = Object.freeze({
    'standard:connect': Object.freeze({ version: '1.0.0', connect }),
    'standard:disconnect': Object.freeze({ version: '1.0.0', disconnect }),
    'standard:events': Object.freeze({ version: '1.0.0', on }),
    'sui:signTransaction': Object.freeze({ version: '2.0.0', signTransaction }),
    'sui:signPersonalMessage': Object.freeze({ version: '1.1.0', signPersonalMessage }),
  } as const);

  const wallet: SodaxSuiStandardWallet = Object.freeze({
    version: '1.0.0' as const,
    name: HANA_ID_NAME,
    icon: STANDARD_WALLET_ICON,
    chains,
    features,
    get accounts() {
      return accounts();
    },
  });

  const leave = registerStandardWallet(wallet, target);
  const unregister = (): void => {
    if (!live) return;
    live = false;
    connected = false;
    hana.removeListener('accountsChanged', onAccounts);
    report();
    listeners.clear();
    leave();
  };
  return Object.freeze({ wallet, unregister });
}
