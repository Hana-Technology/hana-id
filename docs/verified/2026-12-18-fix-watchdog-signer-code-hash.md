# Verified on 2026-12-18: `fix/watchdog-signer-code-hash`

- `apps/watchdog/README.md`: step 2 (the signer's own `view_account`) and step 7 (critical `code_hash`, the baseline on an older snapshot, the dev-env limit: new code always seen at the next run, the pending phase under a 5-min delay still not) against `src/near.ts`, `src/diff.ts`, `src/run.ts` and their tests (not merged, not deployed)
- `docs/operations.md`: the `governance_change` row of the watchdog alert table and the v5 upgrade step 3's watchdog line (the pending upgrade seen only when a run falls inside the delay; the new code always) against `src/diff.ts` (not merged, not deployed)
- `docs/governance-spec.md`: watchdog step 6 now diffs the signer's code hash, with the baseline rule, against `src/diff.ts` (not merged, not deployed)
- `docs/contract-interface.md`: the monitoring hand-off's pending-upgrade row names the watchdog's `pending_upgrade` and `code_hash` alerts, against `src/diff.ts` (not merged, not deployed)
- `docs/playbooks.md`: regenerated from `packages/playbooks/src/alerts.ts` (`governance-change`: the `code_hash` field and its step) (not merged, not deployed)
