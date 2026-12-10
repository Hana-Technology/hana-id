### D323. The nonce cross-check: a silent baseline, relayed rows only, skipped keys never alert
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/nonce-check.ts`, `ledger.ts`,
  `alerts.ts` · Source: spec "Daily nonce cross-check", D34, D93 Q13
- Decision: the keys are `AdminRpc.relayerKeys` (both pools); `view_access_key` at `finality: final` on
  `RELAYER_ACCOUNT`. Explained: N unchanged since the key's last check; or a **relayed** ledger row with
  `(relayer_pk, relayer_nonce) = (key, N)` (the spec's index); or the key's **first** check when the ledger has no
  relayed row of that key at all (its earlier use predates the ledger: the baseline, as the watcher's, D282). Anything
  else is `nonce_unexplained`. A key the account doesn't have, an unreadable RPC or an empty budget skips the key (no
  row, no alert). The unexplained rows are emailed to the security alias as one digest, retried by every 15-minute run
  until accepted (`alerted_at`). `ledger_relayed_since_last` counts relayed rows by `received_at` since the last check.
- Why: a first check that alerted on every key's pre-ledger history would teach staff to ignore the alert.
- Trade-off: a transaction landing seconds before the check whose event write is still in flight can alert once; the
  next day's check explains it.


Superseded by: `apps/admin/src/nonce-check.ts`: At most three keys a run from 00:30 on (D598); with usage capture off, baselines only and no alert (D596) (was: D323: the nonce check runs once at 00:30 UTC and alerts on any nonce with no ledger row)
