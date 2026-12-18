// registerSodaxSolanaWallet: Journear Passport in a page's Solana wallet lists (Wallet Standard), for Sodax's wallet
// kit (`@solana/wallet-adapter-react`, which lists every registered wallet with `standard:connect`, `standard:events`
// and `solana:signTransaction`) and any other Solana wallet list on the page.
//
//   const { wallet, unregister } = registerSodaxSolanaWallet(hana, { network: 'devnet' });
//
// | Feature | Behaviour |
// |---|---|
// | standard:connect | `hana.login()` in the call (so from a click the sign-in window opens in it; at once if signed in), then the user's Solana account. `silent: true` opens nothing: the account if signed in, else none. Solana off: 4100 in `hana.solana`'s words |
// | standard:disconnect | forgets the account in this list only (the user stays signed in; `hana.logout()` signs out) |
// | standard:events | `change` with the new `accounts` when the user signs out or another user signs in, or on disconnect |
// | solana:signTransaction | one transaction (legacy or v0) from the connected account, on this network: core's rule, then `hana.solana.signTransaction`, where the vault decides again. Returns the signed transaction |
// | solana:signMessage | one message from the connected account: core's message rule, then `hana.solana.signMessage`. Returns `{ signedMessage, signature, signatureType: 'ed25519' }` |
//
// Left out on purpose: `solana:signAndSendTransaction` (Journear only signs; the wallet adapter sends through the app's
// own connection) and `solana:signIn`. The wallet signs only a plain SOL send or a token send, so every Sodax action on
// Solana (a deposit, a message to the hub) is refused by the rule before any window; a deposit in words that name the
// provider's signAndSendSodaxDeposit (a wallet is never handed the details a deposit needs).
//
// Registering hands the wallet object to every script on the page, so `unregister` is the boundary: after it, every
// feature refuses (4900) and `accounts` is empty, whoever still holds the object or registered it elsewhere. A request
// whose window is open when the wallet is unregistered, the list disconnected or the user changes is refused when the
// window answers: its result is never returned.
//
// The Wallet Standard types below are written out (no Solana or Wallet Standard package at run time or in the published
// declarations); test/solana-wallet.test.ts checks they fit `@solana/wallet-standard-features` and the wallet adapter's
// `WalletAdapterCompatibleStandardWallet`.
import { ErrorCode, SOLANA_MAINNET_OFF, base64Decode, bytesEqual, parseSolanaAddress } from '@hana-id/core';
import type { HanaAddresses } from '@hana-id/web';
import { HANA_ID_NAME, HanaError, RpcCode } from '@hana-id/web';
import { SODAX_SOLANA_CHAINS, type SodaxSolanaHana, type SodaxSolanaNetwork, checkSolanaMessage, networkMessage, signSolanaTransaction, solanaAddress, solanaNetwork } from './solana-sign.ts';
import { STANDARD_WALLET_ICON, listsMainnetAccount, type StandardIdentifier, type StandardWallet, type StandardWalletAccount, type StandardWalletIcon, type StandardWalletWindow, registerStandardWallet } from './wallet-standard.ts';

/** `solana:signTransaction`'s and `solana:signMessage`'s input account, as an app passes it back. */
type InputAccount = Pick<StandardWalletAccount, 'address'>;

/** A Solana transaction version the wallet signs (`@solana/wallet-standard-features` `SolanaTransactionVersion`). */
export type SodaxSolanaTransactionVersion = 'legacy' | 0;

/** `solana:signTransaction`'s input (`SolanaSignTransactionInput`). */
export interface SodaxSolanaSignTransactionInput {
  readonly account: InputAccount;
  readonly transaction: Uint8Array;
  readonly chain?: StandardIdentifier;
  readonly options?: Readonly<Record<string, unknown>>;
}

/** `solana:signMessage`'s input (`SolanaSignMessageInput`). */
export interface SodaxSolanaSignMessageInput {
  readonly account: InputAccount;
  readonly message: Uint8Array;
}

/** `solana:signMessage`'s output (`SolanaSignMessageOutput`). */
export interface SodaxSolanaSignMessageOutput {
  readonly signedMessage: Uint8Array;
  readonly signature: Uint8Array;
  readonly signatureType: 'ed25519';
}

/** The features Journear Passport's Solana wallet offers, in the Wallet Standard's shapes. */
export type SodaxSolanaWalletFeatures = {
  readonly 'standard:connect': {
    readonly version: '1.0.0';
    readonly connect: (input?: { readonly silent?: boolean }) => Promise<{ readonly accounts: readonly StandardWalletAccount[] }>;
  };
  readonly 'standard:disconnect': { readonly version: '1.0.0'; readonly disconnect: () => Promise<void> };
  readonly 'standard:events': {
    readonly version: '1.0.0';
    readonly on: (event: 'change', listener: (properties: { readonly accounts?: readonly StandardWalletAccount[] }) => void) => () => void;
  };
  readonly 'solana:signTransaction': {
    readonly version: '1.0.0';
    readonly supportedTransactionVersions: readonly SodaxSolanaTransactionVersion[];
    readonly signTransaction: (...inputs: readonly SodaxSolanaSignTransactionInput[]) => Promise<readonly { readonly signedTransaction: Uint8Array }[]>;
  };
  readonly 'solana:signMessage': {
    readonly version: '1.1.0';
    readonly signMessage: (...inputs: readonly SodaxSolanaSignMessageInput[]) => Promise<readonly SodaxSolanaSignMessageOutput[]>;
  };
};

/** Journear Passport's Solana wallet, as registered. */
export interface SodaxSolanaStandardWallet extends StandardWallet {
  readonly name: string;
  readonly icon: StandardWalletIcon;
  readonly chains: readonly `solana:${SodaxSolanaNetwork}`[];
  readonly features: SodaxSolanaWalletFeatures;
}

export interface SodaxSolanaWalletConfig {
  /**
   * The network the wallet signs for, and its only chain (`solana:devnet` or `solana:mainnet`): `'devnet'`, or
   * `'mainnet'` for Journear's staff mainnet demo. Journear Passport's vault refuses a mainnet request from any other
   * app (4100 `mainnet_not_allowed`) before any window; this entry never decides that.
   */
  network: SodaxSolanaNetwork;
}

export interface SodaxSolanaWalletRegistration {
  /** The registered wallet (the object every wallet list on the page holds). */
  readonly wallet: SodaxSolanaStandardWallet;
  /** Takes the wallet out of every list it joined; from then on each of its features refuses. Calling it again does nothing. */
  readonly unregister: () => void;
}

const ACCOUNT_FEATURES = Object.freeze(['solana:signTransaction', 'solana:signMessage'] as const);

/** Developer-facing: the wallet was unregistered. */
const UNREGISTERED = 'This Journear Passport wallet was unregistered';
/** Developer-facing (the plan's list): more or fewer than one transaction in a call. */
const ONE_TRANSACTION = 'Journear signs one transaction per request';
/** Developer-facing: more or fewer than one message in a call. */
const ONE_MESSAGE = 'Journear signs one message per request';
/** Developer-facing: the Wallet Standard input is bytes only (hana.solana also takes base64; this path doesn't). */
const TRANSACTION_BYTES = 'transaction must be bytes (a Uint8Array)';
/** The words hana.ethereum uses for an account that isn't the user's. */
const NOT_OURS = 'The address is not the Journear Passport account';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * Lists Journear Passport as a Solana wallet with every Wallet Standard app on the page (Sodax's wallet kit among
 * them), now and as they start. Call it once, after createHana, where Journear has told you Solana is on. Returns the
 * wallet and `unregister`.
 *
 * Every signature goes through Journear's approval window, and only a plain SOL send or a token send is signed: any
 * other transaction (every Sodax swap, deposit or message on Solana) is refused before the window opens (4100, with
 * `data.reason`). A Sodax deposit is signed only through createSodaxSolanaProvider's signAndSendSodaxDeposit. "Disconnect" in a wallet list forgets the account there; it doesn't sign the user out.
 */
export function registerSodaxSolanaWallet(hana: SodaxSolanaHana, config: SodaxSolanaWalletConfig): SodaxSolanaWalletRegistration {
  if (!isObject(hana) || !isObject(hana.solana) || typeof hana.login !== 'function' || typeof hana.on !== 'function' || typeof hana.removeListener !== 'function') {
    throw new TypeError('registerSodaxSolanaWallet takes the Journear Passport client (createHana)');
  }
  if (!isObject(config)) throw new TypeError('registerSodaxSolanaWallet takes { network }');
  const network = solanaNetwork(config.network);
  const target = (globalThis as { window?: StandardWalletWindow }).window;
  if (!isObject(target) || typeof target.dispatchEvent !== 'function') throw new TypeError('registerSodaxSolanaWallet needs a browser window');
  const chain = SODAX_SOLANA_CHAINS[network];
  const chains = Object.freeze([chain]);

  let live = true;
  /** Whether this list entry holds the account (connect, until disconnect or sign-out). */
  let connected = false;
  /** The account object for the current address (the same object while the address stays, as adapters compare it). */
  let account: StandardWalletAccount | null = null;
  /** What `change` last reported (or connect returned): the account or none. */
  let reported: StandardWalletAccount | null = null;
  const listeners = new Set<(properties: { readonly accounts: readonly StandardWalletAccount[] }) => void>();

  const accountFor = (address: string): StandardWalletAccount => {
    if (account?.address === address) return account;
    const key = parseSolanaAddress(address);
    account = Object.freeze({
      address,
      get publicKey() {
        return key.slice();
      },
      chains,
      features: ACCOUNT_FEATURES,
    });
    return account;
  };

  const current = (): StandardWalletAccount | null => {
    const address = live && connected && listsMainnetAccount(hana, network) ? hana.solana.address : null;
    return address === null ? null : accountFor(address);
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
    if (addresses === null || addresses.solana === undefined) connected = false;
    report();
  };
  hana.on('accountsChanged', onAccounts);
  // A mainnet entry lists the account only in the staff demo: it follows the demo's state.
  const onDemo = (): void => report();
  if (network === 'mainnet') hana.on('mainnetDemoChanged', onDemo);

  const alive = (): void => {
    if (!live) throw new HanaError(ErrorCode.disconnected, UNREGISTERED);
  };

  /** The connected account, which `input` must name, or 4100. */
  const ours = (input: unknown): string => {
    const address = solanaAddress(hana);
    const named = isObject(input) && isObject(input.account) ? input.account.address : undefined;
    if (!connected || named !== address) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
    return address;
  };

  /** After an await: still registered, still connected, still the same user (as before it), or the refusal. */
  const still = (input: unknown, address: string): void => {
    alive();
    if (ours(input) !== address) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
  };

  const connect = async (input?: { readonly silent?: boolean }): Promise<{ readonly accounts: readonly StandardWalletAccount[] }> => {
    alive();
    if (isObject(input) && input.silent === true) {
      if (hana.solana.address !== null) connected = true;
    } else {
      // A mainnet entry for an app known to be outside the staff demo: refused before the sign-in window, in the
      // vault's own words (advisory: the vault stays the gate). Not known yet: sign-in goes on.
      if (network === 'mainnet' && hana.mainnetDemoKnown === true && hana.mainnetDemo == null) {
        throw new HanaError(ErrorCode.unauthorized, SOLANA_MAINNET_OFF, { reason: 'mainnet_not_allowed', chain: 'solana', network: 'mainnet' });
      }
      // In the call, before any await: from a click the sign-in window opens in it.
      await hana.login();
      alive();
      solanaAddress(hana);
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

  const signTransaction = async (...inputs: readonly SodaxSolanaSignTransactionInput[]): Promise<readonly { readonly signedTransaction: Uint8Array }[]> => {
    alive();
    if (inputs.length !== 1) throw new HanaError(RpcCode.invalidParams, ONE_TRANSACTION);
    const [input] = inputs;
    const address = ours(input);
    const { transaction, chain: asked } = input as SodaxSolanaSignTransactionInput;
    if (asked !== undefined && asked !== chain) throw new HanaError(RpcCode.invalidParams, networkMessage(network));
    if (!(transaction instanceof Uint8Array)) throw new HanaError(RpcCode.invalidParams, TRANSACTION_BYTES);
    // No await before this call: the rule, then the vault's request, in the caller's click.
    const signed = await signSolanaTransaction(hana, network, address, Uint8Array.from(transaction));
    // While the window was open the wallet may have been unregistered, the list disconnected or the user changed: the
    // signature then goes to no one (the vault still signed what the user approved, and it is never broadcast here).
    still(input, address);
    return [{ signedTransaction: base64Decode(signed.signedTransaction) }];
  };

  const signMessage = async (...inputs: readonly SodaxSolanaSignMessageInput[]): Promise<readonly SodaxSolanaSignMessageOutput[]> => {
    alive();
    if (inputs.length !== 1) throw new HanaError(RpcCode.invalidParams, ONE_MESSAGE);
    const [input] = inputs;
    const address = ours(input);
    const { message } = input as SodaxSolanaSignMessageInput;
    if (!(message instanceof Uint8Array)) throw new HanaError(RpcCode.invalidParams, 'signMessage takes { message }');
    const bytes = Uint8Array.from(message);
    checkSolanaMessage(bytes, address);
    const r = await hana.solana.signMessage({ message: bytes });
    // As for a transaction; and the vault signs with the session's key, so a switched user is not the account asked for.
    still(input, address);
    if (!bytesEqual(r.publicKey, parseSolanaAddress(address))) throw new HanaError(ErrorCode.unauthorized, NOT_OURS);
    return [{ signedMessage: r.signedMessage, signature: r.signature, signatureType: 'ed25519' }];
  };

  const features: SodaxSolanaWalletFeatures = Object.freeze({
    'standard:connect': Object.freeze({ version: '1.0.0', connect }),
    'standard:disconnect': Object.freeze({ version: '1.0.0', disconnect }),
    'standard:events': Object.freeze({ version: '1.0.0', on }),
    'solana:signTransaction': Object.freeze({ version: '1.0.0', supportedTransactionVersions: Object.freeze(['legacy', 0] as const), signTransaction }),
    'solana:signMessage': Object.freeze({ version: '1.1.0', signMessage }),
  } as const);

  const wallet: SodaxSolanaStandardWallet = Object.freeze({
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
    if (network === 'mainnet') hana.removeListener('mainnetDemoChanged', onDemo);
    report();
    listeners.clear();
    leave();
  };
  return Object.freeze({ wallet, unregister });
}
