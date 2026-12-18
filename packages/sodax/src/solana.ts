// @hana-id/sodax/solana (optional): Journear Passport's Solana wallet for Sodax apps, on Solana devnet, or mainnet for
// Journear's staff mainnet demo (the vault refuses every other app's mainnet request).
// Its own entry point, so an app that doesn't use Solana with Sodax loads none of it.
//
//   registerSodaxSolanaWallet(hana, { network: 'devnet' })            a Wallet Standard wallet, for Sodax's wallet kit
//                                                                      (@solana/wallet-adapter-react) and other Solana
//                                                                      wallet lists
//   createSodaxSolanaProvider(hana, { network: 'devnet', rpcUrl })    an ISolanaWalletProvider, for apps that call
//                                                                      @sodax/sdk themselves; on mainnet its
//                                                                      signAndSendSodaxDeposit signs a Sodax deposit
//                                                                      built in Sodax's raw mode, with its details
//
// Everything signs through `hana.solana`, each request checked by core's own rule before the vault decides again.
// Plain SOL sends and token sends go through either; a Sodax deposit only through signAndSendSodaxDeposit (the wallet
// and the provider's other members refuse it, naming that member), and the vault reads it whole before signing. It imports no Solana library: transactions
// go through @hana-id/core's own codec, and the provider's RPC calls through plain JSON-RPC.
export { SODAX_DEPOSIT_NEEDS_RAW_MODE, SODAX_DEPOSIT_NOT_ON_DEVNET, SODAX_SOLANA_CHAINS, type SodaxSolanaHana, type SodaxSolanaNetwork } from './solana-sign.ts';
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
export {
  SOLANA_CONFIRM_POLL_MS,
  SOLANA_CONFIRM_TIMEOUT_MS,
  type SodaxSolanaDepositSent,
  type SodaxSolanaProvider,
  type SodaxSolanaProviderConfig,
  type SodaxSolanaRawDeposit,
  type SodaxSolanaProviderHana,
  createSodaxSolanaProvider,
} from './solana-provider.ts';
