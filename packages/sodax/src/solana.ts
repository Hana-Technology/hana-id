// @hana-id/sodax/solana (optional): Journear Passport's Solana wallet for Sodax apps, on Solana devnet only for now.
// Its own entry point, so an app that doesn't use Solana with Sodax loads none of it.
//
// What it will hold (the Solana and Sui providers design, under D1130 and D1133):
//
//   registerSodaxSolanaWallet(hana, …)     a Wallet Standard wallet, for Sodax's wallet kit (@solana/wallet-adapter-react)
//   createSodaxSolanaProvider(hana, …)     an ISolanaWalletProvider, for apps that call @sodax/sdk themselves
//
// Both sign through `hana.solana`, plain SOL sends and token sends only; every Sodax program call stays refused by the
// vault's rule. Today it holds only the networks and their Wallet Standard chain ids. It imports no Solana library:
// transactions go through @hana-id/core's own codec and plain JSON-RPC.
import type { SolanaSignTransactionParams } from '@hana-id/web';

/** The Solana networks Journear Passport signs for: `'devnet'` only, for now. */
export type SodaxSolanaNetwork = SolanaSignTransactionParams['network'];

/** Each network's Wallet Standard chain id, as a Solana wallet list matches it. */
export const SODAX_SOLANA_CHAINS: Readonly<Record<SodaxSolanaNetwork, `solana:${SodaxSolanaNetwork}`>> = Object.freeze({ devnet: 'solana:devnet' });
