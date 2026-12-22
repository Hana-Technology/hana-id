// `@hana-id/core/solana-preview` (workspace only, not published): the Solana test run (phase 2), the twin of the EVM
// preview's engine. Its one caller is the approval window (packages/web src/auth/preview/solana-test-run.ts), behind
// the manifest's `solana.preview`, off by default.
export { SOLANA_FUNDS_ERRORS, SOLANA_MAX_SLOT_GAP, agreeSolanaReads, sameAccount, sameAccounts, solanaFailWhy } from './agree.ts';
export { SolanaReadError, canonicalJson, parseAccount, parseAccounts, parseSimulation, rpcResult } from './parse.ts';
export { SOLANA_PROVIDER_SPACING_MS, SOLANA_TEST_RUN_COMMITMENT, solanaTestRunSource, type SolanaDepositCheckSource, type SolanaTestRunSource, type SolanaTestRunSourceOptions } from './source.ts';
export type {
  SolanaAccountRead,
  SolanaAccountState,
  SolanaAgreement,
  SolanaFailWhy,
  SolanaProviderRead,
  SolanaRecheck,
  SolanaRecipientKind,
  SolanaSimulation,
  SolanaTestRun,
  SolanaTestRunRequest,
  SolanaTokenAgreement,
  SolanaTokenBalance,
  SolanaTokenCheck,
  SolanaTokenCheckRequest,
  SolanaTokenProviderRead,
  SolanaTokenSimulation,
  SolanaTokenVerdict,
} from './types.ts';
// Phase 3b (D1113): the token send's check, which holds Approve.
export { W as TOKEN_WATCHED, agreeTokenReads, recipientKind, tokenKeyIndex, tokenVerdict, tokenWatched } from './token-check.ts';
export { SOLANA_RENT_SYSVAR, SOLANA_SYSVAR_OWNER, freshTokenAccount, parseMint, parseRent, parseTokenAccount, parseTokenBalances, parseTokenSimulation, rentMinimum } from './token-parse.ts';
export { sameTokenCheck, solanaTokenCheckHolds, solanaTokenSetupOverMax } from './token-view.ts';
export { notAsShown, solanaTestRunView } from './view.ts';
// The Sodax deposit's check (the second gate): the approval window holds Approve on it.
export {
  DEPOSIT_WATCHED,
  SODAX_SOLANA_SEND_MESSAGE_DISCRIMINATOR_HEX,
  agreeDepositReads,
  depositVerdict,
  parseDepositSimulation,
  parseInnerInstruction,
  parseInnerInstructions,
  sameDepositCheck,
  sodaxSolanaSendMessageData,
  solanaDepositCheckHolds,
  solanaDepositKeys,
  solanaDepositWatched,
  type SolanaDepositAgreement,
  type SolanaDepositCheck,
  type SolanaDepositCheckRequest,
  type SolanaDepositProviderRead,
  type SolanaDepositSimulation,
  type SolanaDepositVerdict,
  type SolanaInnerGroup,
  type SolanaInnerInstruction,
} from './deposit-check.ts';
// The EVM preview's transport, shared: no credentials, no referrer, no cache, no redirects, answers size-capped.
export { fetchTransport, isEndpointUrl } from '../evm-preview/transport.ts';
export type { PreviewTransport } from '../evm-preview/types.ts';
