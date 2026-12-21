# Verified on 2026-12-21: `chore/watch-record-nits`

- `docs/operations.md`: the record rules held offline by `recordNetworkProblems` (no slot recorded twice in one storage record, a record problem, exit 1; a hub validator word must hold an address, 12 zero bytes then 20) checked against `scripts/lib/reviewed-programs-check.ts` and its tests (not merged, not deployed)
