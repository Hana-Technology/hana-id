// @hana-id/sodax/sui (optional): Journear Passport's Sui wallet for Sodax apps, on Sui testnet only for now. Its own
// entry point, so an app that doesn't use Sui with Sodax loads none of it.
//
// What it will hold (the Solana and Sui providers design, under D1130 and D1133):
//
//   registerSodaxSuiWallet(hana, …)     a Wallet Standard wallet, for Sodax's wallet kit (@mysten/dapp-kit-react)
//   createSodaxSuiProvider(hana, …)     an ISuiWalletProvider, for apps that call @sodax/sdk themselves
//
// Both sign through `hana.sui`, plain SUI sends and token sends only; every Sodax Move call stays refused by the
// vault's rule. Today it holds only the networks and their Wallet Standard chain ids.
//
// @mysten/sui is an optional peer for this entry alone: its modules load it through ./sui-peer.ts on first use (a Sui
// wallet is handed a transaction as JSON, and building its bytes needs the app's own Sui library and a node). Importing
// this entry never loads it, so the entry imports even where it isn't installed.
import type { SuiSignTransactionParams } from '@hana-id/web';

/** The Sui networks Journear Passport signs for: `'testnet'` only, for now. */
export type SodaxSuiNetwork = SuiSignTransactionParams['network'];

/** Each network's Wallet Standard chain id, as a Sui wallet list matches it. */
export const SODAX_SUI_CHAINS: Readonly<Record<SodaxSuiNetwork, `sui:${SodaxSuiNetwork}`>> = Object.freeze({ testnet: 'sui:testnet' });
