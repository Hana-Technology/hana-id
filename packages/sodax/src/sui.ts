// @hana-id/sodax/sui (optional): Journear Passport's Sui wallet for Sodax apps, on Sui testnet, or mainnet for Journear's
// staff mainnet demo (the vault refuses every other app's mainnet request). Its own entry point, so an app that doesn't
// use Sui with Sodax loads none of it.
//
//   registerSodaxSuiWallet(hana, { network: 'testnet', grpcUrl })   a Wallet Standard wallet, for Sodax's wallet kit
//                                                                    (@mysten/dapp-kit-react) and other Sui wallet lists
//   createSodaxSuiProvider(hana, { network: 'testnet', grpcUrl })   an ISuiWalletProvider, for apps that call
//                                                                    @sodax/sdk themselves
//
// Everything signs through `hana.sui`, plain SUI sends and token sends only, each checked by core's own rule before
// the vault decides again; every Sodax Move call stays refused.
//
// @mysten/sui is an optional peer for this entry alone, 2.x: ./sui-peer.ts loads it on the first transaction or node
// call (a Sui wallet is handed a transaction as JSON, and building its bytes needs the app's own Sui library and a node). Importing
// this entry never loads it, so the entry imports and bundles even where it isn't installed, and nothing in its
// published types names it.
import { type SodaxSuiProvider, type SodaxSuiProviderConfig, type SodaxSuiProviderHana, createSuiProvider } from './sui-provider.ts';
import { loadMystenSui } from './sui-peer.ts';
import type { SodaxSuiHana, SuiLibrary } from './sui-sign.ts';
import { type SodaxSuiWalletConfig, type SodaxSuiWalletRegistration, createSodaxSuiWallet } from './sui-wallet.ts';
import type { StandardWalletWindow } from './wallet-standard.ts';

export { SODAX_SUI_CHAINS, type SodaxSuiHana, type SodaxSuiNetwork } from './sui-sign.ts';
export type { SodaxSuiProvider, SodaxSuiProviderConfig, SodaxSuiProviderHana } from './sui-provider.ts';
export type {
  SodaxSuiSignPersonalMessageInput,
  SodaxSuiSignTransactionInput,
  SodaxSuiSigned,
  SodaxSuiStandardWallet,
  SodaxSuiWalletConfig,
  SodaxSuiWalletFeatures,
  SodaxSuiWalletRegistration,
} from './sui-wallet.ts';

/**
 * Lists Journear Passport as a Sui wallet with every Wallet Standard app on the page (Sodax's wallet kit among them),
 * now and as they start. Call it once, after createHana, where Journear has told you Sui is on. Returns the wallet and
 * `unregister`. Signing needs `@mysten/sui` 2.x installed (loaded on the first transaction).
 *
 * Every signature goes through Journear's approval window, and only a plain SUI send or a token send is signed: any
 * other transaction (every Sodax swap, deposit or message on Sui) is refused (4100, with `data.reason`), and the
 * window opened for it closes at once. "Disconnect" in a wallet list forgets the account there; it doesn't sign the
 * user out.
 */
export function registerSodaxSuiWallet(hana: SodaxSuiHana, config: SodaxSuiWalletConfig): SodaxSuiWalletRegistration {
  return createSodaxSuiWallet(hana, config, {
    loadSui: loadMystenSui satisfies () => Promise<SuiLibrary>,
    window: (globalThis as { window?: StandardWalletWindow }).window,
  });
}

/**
 * A Sodax `ISuiWalletProvider` for apps that call `@sodax/sdk` themselves (`walletProvider`). Create it after
 * createHana, where Journear has told you Sui is on. `grpcUrl` is a Sui gRPC-Web node of `network`, checked once to be
 * it. Signing and node calls need `@mysten/sui` 2.x installed (loaded on first use).
 *
 * `signAndExecuteTxn` signs through Journear's approval window and then executes on `grpcUrl`; only a plain SUI send or
 * a token send is signed: any other transaction (every Sodax swap, deposit or message on Sui) is refused (4100, with
 * `data.reason`), and the window opened for it closes at once. `viewContract` and `getCoins` only read. `dispose()`
 * ends it: every member then refuses (4900).
 */
export function createSodaxSuiProvider(hana: SodaxSuiProviderHana, config: SodaxSuiProviderConfig): SodaxSuiProvider {
  return createSuiProvider(hana, config, { loadSui: loadMystenSui satisfies () => Promise<SuiLibrary> });
}
