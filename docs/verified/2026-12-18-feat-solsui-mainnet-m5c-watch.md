# Verified on 2026-12-18: `feat/solsui-mainnet-m5c-watch`

- `docs/operations.md`: "Sodax upgrade watch" (the Sui row, Sui's reads and freshness rules, the caps' object versions as notices, "When Sodax upgrades its Sui package", "Not watched on Sui yet") and deploy-check's `reviewed-programs` row checked against `scripts/lib/reviewed-programs-check.ts`, `scripts/lib/sui-program-read.ts`, `scripts/lib/sui-package-diff.ts` and the record (not merged, not deployed)
- `docs/program-review.md`: "The upgrade check" Sui bullet (the four record kinds, the notice and failure rules, the diff tool) checked against `scripts/lib/reviewed-programs-record.ts` and `scripts/lib/reviewed-programs-check.ts`
- `docs/security.md`: the Sui reader's "what the bytes can't prove" and the upgrade watch's "What exists" checked against the Sui check and its hostile tests (`scripts/test/reviewed-programs-sui.test.ts`)
- `docs/architecture.md`: the M5b Sui reader paragraph's upgrade watch sentence checked against the record's Sui entries and `check-reviewed-programs`
