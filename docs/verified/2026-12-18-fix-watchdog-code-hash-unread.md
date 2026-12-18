# Verified on 2026-12-18: `fix/watchdog-code-hash-unread`

- `docs/operations.md`: the watchdog alert table's new `code_hash_unread` row and the `code_hash_baseline` wording checked against apps/watchdog/src/run.ts step 2 (views without the hash still make the snapshot, acts run, the stored hash is kept) and checks.ts, and the run tests that cover it (not merged, not deployed)
- `apps/watchdog/README.md`: step 2's isolated code hash read and step 7's code-hash limits checked against run.ts, diff.ts (an unread hash compares nothing) and the new run tests (not merged, not deployed)
- `docs/playbooks.md`: regenerated from packages/playbooks after adding `code_hash_unread` to governance-change (its signal and the "New code on the signer" step), and the code-hash-baseline step's check-by-hand line after a `code_hash_unread` (not merged, not deployed)
