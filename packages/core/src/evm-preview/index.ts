// `@hana-id/core/evm-preview` (workspace only, not published): the EVM transaction preview's engine (D976 phase 1).
// Its one caller is the approval window (D976 phase 2: packages/web src/auth/preview/), behind the manifest's
// `evm.preview` switch, off by default.
export { agreeRuns, sameDeltas } from './agree.ts';
export { NATIVE_LOG_ADDRESS, TRANSFER_TOPIC, nominateEmitters, nominateTokens, revertReason, unmeasuredChange } from './discover.ts';
export { MAX_ANSWER_BYTES, MAX_BLOCK_GAP, MAX_CALLS_PER_ENDPOINT, MAX_TOKENS, PREVIEW_CHAINS, READ_GAS, READER_FUNDING_HEADROOM, isPreviewChain } from './limits.ts';
export { READER_CODE } from './reader.ts';
export { listedTokens, previewSource, type PreviewSourceOptions } from './source.ts';
export { fetchTransport, isEndpointUrl } from './transport.ts';
export type { AssetDelta, PreviewAsset, PreviewFailWhy, PreviewRequest, PreviewRun, PreviewSource, PreviewTransport, PreviewUnavailableWhy } from './types.ts';
export { NO_PREVIEW, previewView, previewWanted, type CompleteEstimatedMovement, type CompletePreviewView, type EstimatedMovement, type PartialPreviewView, type PreviewLine, type PreviewLineCode, type PreviewView } from './view.ts';
