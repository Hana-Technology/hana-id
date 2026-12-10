### D739. The relay decodes delegates itself for now; it can move to the core build's NEAR codec (proposed)
- Date 2026-11-11 · Status: as D730
- Decision: `apps/api/src/near/delegate.ts` has its own strict decoder and transaction encoder (tested byte for byte
  against @near-js), so the relay didn't wait on `packages/core/src/near/`; once that codec lands, the relay can use it
  if it is as strict (exact length, the slice of signed bytes kept).
- Address impact: none.

