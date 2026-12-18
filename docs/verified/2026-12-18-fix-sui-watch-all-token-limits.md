# Verified on 2026-12-18: `fix/sui-watch-all-token-limits`

- `docs/operations.md`: "Sodax upgrade watch" Sui row (every token's rate limit, the record's coverage rule for the rate limits' AdminCap) and "Not watched on Sui yet" checked against `scripts/lib/reviewed-programs-record.ts` and `suiRowProblems` in `scripts/lib/reviewed-programs-check.ts` (not merged, not deployed)
- `docs/security.md`: the upgrade watch's "What exists" Sui list (all 19 token limits, the coverage rule) checked against the record and `scripts/test/reviewed-programs-sui.test.ts`
- `docs/program-review.md`: "The upgrade check" Sui bullet and its "Not watched" line checked against the record's token limits
