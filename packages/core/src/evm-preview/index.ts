// `@hana-id/core/evm-preview` (workspace only, not published): the EVM transaction preview's engine (D976 phase 1; permissions since phase 3, collectibles since phase 4, the exact cards' double-check since phase 5).
// Its one caller is the approval window (D976 phase 2: packages/web src/auth/preview/), behind the manifest's
// `evm.preview` switch, off by default.
export { agreeRuns, sameCounts, sameDeltas, sameItems, samePermissions } from './agree.ts';
export { cardMismatch, cardPromise, cardPromises, type CardMismatch, type CardPromise } from './expect.ts';
export {
  APPROVAL_FOR_ALL_TOPIC,
  APPROVAL_TOPIC,
  NATIVE_LOG_ADDRESS,
  PERMIT2_APPROVAL_TOPIC,
  PERMIT2_PERMIT_TOPIC,
  SYSTEM_LOG_ADDRESS,
  TRANSFER_BATCH_TOPIC,
  TRANSFER_SINGLE_TOPIC,
  TRANSFER_TOPIC,
  isCoinLog,
  nominateEmitters,
  nominateItems,
  unreadableItems,
  nominatePermissions,
  nominateTokens,
  permissionOf,
  revertReason,
  unmeasuredChange,
  type ItemQuery,
  type PermissionQuery,
} from './discover.ts';
export { DEPOSIT_TOPIC, HARMLESS_NOTES, type HarmlessNote, harmlessNotesOn } from './harmless-notes.ts';
export { ARBITRUM_READER_EXTRA_GAS, ARBITRUM_SEQUENCER, ARBSYS_CALL_GAS, LOWEST_PROVIDER_GAS_CAP, MAX_ANSWER_BYTES, PROVIDER_GAS_CAPS, SONIC_SIMULATED_BLOCK_SECONDS, SONIC_UNUSED_GAS_DIVISOR, chargedGas, providerGasCap, roundFitsProviders, MAX_BLOCK_GAP, MAX_BLOCK_GAPS, maxBlockGap, MAX_CALLS_PER_ENDPOINT, MAX_ITEMS, MAX_PERMISSIONS, MAX_READER_GAS, MAX_TOKENS, MAX_TX_GAS, PERMIT2_ADDRESS, PREVIEW_CANDIDATE_CHAINS, PREVIEW_CHAINS, PREVIEW_MAINNET_DEMO_CHAINS, READ_GAS, READER_FUNDING_HEADROOM, isPreviewCandidateChain, isPreviewChain, isPreviewMainnetDemoChain, maxReaderGas, readerGasOn, type ChainFamily, type PreviewChain } from './limits.ts';
export { ARBITRUM_READER_CODE, ARBSYS_ADDRESS, ARBSYS_SELECTORS, READER_CODE, READ_SELECTORS, SLOT_READER_CODE } from './reader.ts';
export { listedTokens, previewSource, type PreviewSourceOptions } from './source.ts';
export { fetchTransport, isEndpointUrl } from './transport.ts';
export type { AssetDelta, CountChange, ItemChange, PermissionChange, Permit2Allowance, PreviewAsset, PreviewFailWhy, PreviewRequest, PreviewRun, PreviewSource, PreviewTransport, PreviewUnavailableCause, PreviewUnavailableWhy } from './types.ts';
export { NO_PREVIEW, notTriedView, previewKind, previewView, previewWanted, silentView, type PreviewViewOptions, type CompleteEstimatedMovement, type CompleteEstimatedPermission, type CompletePreviewView, type EstimatedMovement, type EstimatedPermission, type PartialEstimatedPermission, type PartialPreviewView, type PreviewLine, type PreviewLineCode, type PreviewView } from './view.ts';
export { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD } from './permit2-pins.ts';
