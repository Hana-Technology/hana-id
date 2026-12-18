// Wallet Standard registration, for the Solana and Sui wallet-list entries (`@hana-id/sodax/solana`, `/sui`). Not
// exported by any entry: each entry's `register…` function builds its wallet and hands it to `registerStandardWallet`.
//
// Sodax's wallet kit lists Solana wallets through `@solana/wallet-adapter-react` and Sui wallets through
// `@mysten/dapp-kit-react`. Both fill their lists from the Wallet Standard (`@wallet-standard/app`'s `getWallets()`),
// whose page protocol is two window events, so no library is needed at run time:
//
// - `wallet-standard:register-wallet`, dispatched by the wallet: its `detail` is a callback that an app already
//   listening calls with its `{ register }` API.
// - `wallet-standard:app-ready`, dispatched by an app when it starts: its `detail` is that `{ register }` API, for
//   wallets that registered before the app was there.
//
// So a wallet is listed whether the app starts before or after it, and by every copy of `@wallet-standard/app` on the
// page (each keeps its own list). `registerStandardWallet` does both halves, as `@wallet-standard/wallet`'s
// `registerWallet` does, and also returns an `unregister`: it stops answering `app-ready` and calls each app's own
// unregister, so the wallet leaves every list it joined.
//
// The types below are the Wallet Standard's (`@wallet-standard/base` 1.1), written out so that the published
// declarations need no Wallet Standard package; test/wallet-standard.test.ts checks they fit `@wallet-standard/base`.
// Registering hands the wallet object to every script on the page, as any Wallet Standard wallet does: the page is
// the partner's, which already holds the Journear Passport client. What the wallet can be asked is each entry's
// business (only the requests Journear signs, each through the vault's own rule).
import { HANA_ID_ICON } from '@hana-id/web';

/** A Wallet Standard identifier: a chain (`solana:devnet`, `sui:testnet`) or a feature (`standard:connect`). */
export type StandardIdentifier = `${string}:${string}`;

/** The Wallet Standard's icon form: a base64 data URI. */
export type StandardWalletIcon = `data:image/${'svg+xml' | 'webp' | 'png' | 'gif'};base64,${string}`;

/** A Wallet Standard account (`@wallet-standard/base` `WalletAccount`). */
export interface StandardWalletAccount {
  readonly address: string;
  readonly publicKey: Uint8Array;
  readonly chains: readonly StandardIdentifier[];
  readonly features: readonly StandardIdentifier[];
  readonly label?: string;
  readonly icon?: StandardWalletIcon;
}

/** A Wallet Standard wallet (`@wallet-standard/base` `Wallet`). */
export interface StandardWallet {
  readonly version: '1.0.0';
  readonly name: string;
  readonly icon: StandardWalletIcon;
  readonly chains: readonly StandardIdentifier[];
  readonly features: Readonly<Record<StandardIdentifier, unknown>>;
  readonly accounts: readonly StandardWalletAccount[];
}

/** What registering needs of the page: its `window`. */
export interface StandardWalletWindow {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
  dispatchEvent(event: Event): boolean;
}

/** An app's half of the protocol: `register(wallet)` lists the wallet and returns its unregister. */
interface AppRegisterApi {
  register(wallet: StandardWallet): unknown;
}

const REGISTER_WALLET = 'wallet-standard:register-wallet';
const APP_READY = 'wallet-standard:app-ready';

/**
 * Journear Passport's mark in the Wallet Standard's form: the same SVG as `HANA_ID_ICON` (the EIP-6963 and Stellar
 * Wallets Kit icon), base64-encoded, since the standard's icon type is a base64 data URI.
 */
export const STANDARD_WALLET_ICON: StandardWalletIcon = `data:image/svg+xml;base64,${btoa(decodeURIComponent(HANA_ID_ICON.slice('data:image/svg+xml,'.length)))}`;

/**
 * The register event. As the standard's own, it doesn't bubble and can't be stopped: a listener that calls
 * `stopImmediatePropagation()` could otherwise hide the wallet from every app after it, so those calls do nothing.
 */
class RegisterWalletEvent extends Event {
  readonly #detail: (api: unknown) => void;

  constructor(callback: (api: unknown) => void) {
    super(REGISTER_WALLET, { bubbles: false, cancelable: false, composed: false });
    this.#detail = callback;
  }

  get detail(): (api: unknown) => void {
    return this.#detail;
  }

  override preventDefault(): void {}
  override stopImmediatePropagation(): void {}
  override stopPropagation(): void {}
}

const isAppApi = (v: unknown): v is AppRegisterApi => typeof v === 'object' && v !== null && typeof (v as { register?: unknown }).register === 'function';

/**
 * Lists `wallet` with every Wallet Standard app on the page, now and as they start. Returns `unregister`, which takes
 * it out of every list it joined and stops it joining new ones; calling it again does nothing.
 *
 * Any script can send `app-ready` or call the register callback, so each app's API is joined once (a re-sent
 * `app-ready` does nothing). There is no cap on how many: a cap could be filled with fake apps and hide the wallet from
 * a real one that starts later, while a script that sends fakes without end only spends the page's memory, which it
 * can do anyway. An app that throws while unregistering doesn't stop the others or the caller's cleanup: its error is
 * reported to the page afterwards (thrown from a timer), not thrown.
 *
 * Requests in flight are each entry's business: the helper only lists and unlists, and the entry's wallet must refuse
 * after its unregister, also when a request it started finishes later.
 */
export function registerStandardWallet(wallet: StandardWallet, target: StandardWalletWindow): () => void {
  let done = false;
  const joined = new Set<AppRegisterApi>();
  const unregisters: (() => void)[] = [];
  const registerWith = (api: unknown): void => {
    if (done || !isAppApi(api) || joined.has(api)) return;
    joined.add(api);
    const unregister = api.register(wallet);
    if (typeof unregister === 'function') unregisters.push(unregister as () => void);
  };
  const onAppReady = (event: Event): void => registerWith((event as { detail?: unknown }).detail);

  target.dispatchEvent(new RegisterWalletEvent(registerWith));
  target.addEventListener(APP_READY, onAppReady);

  return () => {
    if (done) return;
    done = true;
    target.removeEventListener(APP_READY, onAppReady);
    joined.clear();
    for (const unregister of unregisters.splice(0)) {
      try {
        unregister();
      } catch (error) {
        setTimeout(() => {
          throw error;
        }, 0);
      }
    }
  };
}

/**
 * Whether a wallet entry for `network` lists the account: always on a test network; on mainnet only for Journear's
 * staff mainnet demo (`hana.mainnetDemo` non-null once `hana.mainnetDemoKnown`). Advisory only, so a page outside the
 * demo shows no mainnet account: the vault stays the gate and refuses every other app's mainnet request.
 */
export function listsMainnetAccount(hana: { readonly mainnetDemo?: unknown; readonly mainnetDemoKnown?: boolean }, network: string): boolean {
  return network !== 'mainnet' || (hana.mainnetDemoKnown === true && hana.mainnetDemo != null);
}
