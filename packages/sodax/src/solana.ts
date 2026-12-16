// @hana-id/sodax/solana (optional): Journear Passport's Solana wallet for Sodax apps, on Solana devnet only for now.
// Its own entry point, so an app that doesn't use Solana with Sodax loads none of it.
//
//   registerSodaxSolanaWallet(hana, { network: 'devnet' })   a Wallet Standard wallet, for Sodax's wallet kit
//                                                             (@solana/wallet-adapter-react) and other Solana wallet lists
//
// Still to come (the Solana and Sui providers design, under D1130 and D1133): createSodaxSolanaProvider(hana, …), an
// ISolanaWalletProvider for apps that call @sodax/sdk themselves.
//
// Everything signs through `hana.solana`, plain SOL sends and token sends only, each checked by core's own rule
// before the vault decides again; every Sodax program call stays refused. It imports no Solana library: transactions
// go through @hana-id/core's own codec.
export { SODAX_SOLANA_CHAINS, type SodaxSolanaHana, type SodaxSolanaNetwork } from './solana-sign.ts';
export {
  type SodaxSolanaSignMessageInput,
  type SodaxSolanaSignMessageOutput,
  type SodaxSolanaSignTransactionInput,
  type SodaxSolanaStandardWallet,
  type SodaxSolanaTransactionVersion,
  type SodaxSolanaWalletConfig,
  type SodaxSolanaWalletFeatures,
  type SodaxSolanaWalletRegistration,
  registerSodaxSolanaWallet,
} from './solana-wallet.ts';
