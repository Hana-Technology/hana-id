### D207. CLI writes: the commit row first, everything else gated on it, read back
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (settled by the M1 rehearsal, below); built and tested on SQLite · Source:
  spec §RPC "CAS" applied to the CLI; batch B's settings guard; review L2 and its re-check
- Decision: every CLI write is one `wrangler d1 execute --command` of several statements: first the write's
  `app_changes` row, inserted only while the compare-and-swap predicate holds (the version read, or for settings also
  every settings column as read); then the version bump with the same predicate and only if that row exists; then
  every other statement only if that row exists. The CLI reads the row back and reports a stale write. No statement
  depends on another's row count (`changes()`). The CAS is safe because D1 runs each query (one `--command`, all its
  statements) as one implicit transaction: nothing else writes between the predicate and the bump, and a failing
  statement aborts the whole write. (The CLI tests run each command statement by statement, with no transaction
  around it, which shows the ordering needs nothing more within one writer.)
- To confirm: the M1 rehearsal (`docs/operations.md` step 3) checks on a scratch remote D1 that a `--command` whose
  last statement fails leaves its first one unapplied, and runs one CLI CAS write (`app:suspend`, `app:resume`)
  through the real path; that settles this decision.
- Rejected: a guard UPDATE followed by `WHERE changes() = 1` (relies on SQLite's per-connection row count across
  statements); a bare version check on each later statement (`version = read + 1`), which another writer's bump to
  the same number would satisfy.

