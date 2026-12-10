### D218. KMS call limits: one `Sign` per mint, no retry, a 3 s deadline, a 4 KiB answer cap, fail closed
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)** · Source: build of the spec's latency budget and "Mint flood" row
  (`apps/api/src/identity/kms.ts`)
- Decision: each mint sends at most one `Sign` request; aws4fetch's retries are off and the adapter never calls twice.
  One 3 s deadline covers the request and its body (a stalled body is a timeout), the answer is read up to 4 KiB, and
  every failure (refusal, throttling, timeout, network error, garbage, a failed self-check) is `503
  identity_signer_unavailable` with a fixed reason code in the log (`kms_timeout`, `kms_throttled`, `kms_bad_answer`,
  …). The vault's next refresh is a new mint (a new `jti`), so a retry happens a level up and is counted there. Known
  gap, for the reconciliation's build: a `Sign` that KMS completed but whose answer never arrived (timeout) or was
  refused by the self-check is in CloudTrail without a counted token; today only the log explains it, and the
  reconciliation job adds a per-hour, per-kid count of sent `Sign` requests so that "CloudTrail ≤ requests sent" is
  exact.
- Why: a retry inside a mint can double the signatures for one token in a way the reconciliation can't tell from
  misuse, and KMS throttling is better answered by less load than by more; 3 s is far above KMS's normal latency (the
  budget is ≤ 100 ms p95) and well under the vault's wait.
- Rejected: a retry on 5xx or throttling; a migration for the attempts count now (no consumer before the reconciliation
  job, and migration numbers are reserved by other branches).

