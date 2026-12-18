# Verified on 2026-12-18: `test/receipt-batch-gap-flake`

- `docs/operations.md`: the receipt-batch gap (sponsor reconciler) checked against `receiptsBatch` in apps/api/src/evm/sponsor-chain.ts: counted from the last batch's end, no overlap even with gapMs 0, a cut-off batch holds up to timeoutMs + gapMs, a wait past twice that defers the row (not merged, not deployed)
