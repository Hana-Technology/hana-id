// `@hana-id/core/evm-preview` (workspace only, not published): the EVM transaction preview's engine. Phase 1 of
// D976: nothing calls it yet; the window, the manifest switch and the page's CSP come in phase 2.
export { agreeRuns, sameDeltas } from './agree.ts';
export { NATIVE_LOG_ADDRESS, TRANSFER_TOPIC, nominateEmitters, nominateTokens, revertReason, unmeasuredChange } from './discover.ts';
export { MAX_ANSWER_BYTES, MAX_BLOCK_GAP, MAX_CALLS_PER_ENDPOINT, MAX_TOKENS, PREVIEW_CHAINS, READ_GAS, READER_FUNDING_HEADROOM, isPreviewChain } from './limits.ts';
export { READER_CODE } from './reader.ts';
export { listedTokens, previewSource, type PreviewSourceOptions } from './source.ts';
export { fetchTransport, isEndpointUrl } from './transport.ts';
export type { AssetDelta, PreviewAsset, PreviewFailWhy, PreviewRequest, PreviewRun, PreviewSource, PreviewTransport, PreviewUnavailableWhy } from './types.ts';
export { NO_PREVIEW, previewView, previewWanted, type CompleteEstimatedMovement, type CompletePreviewView, type EstimatedMovement, type PartialPreviewView, type PreviewLine, type PreviewLineCode, type PreviewView } from './view.ts';
