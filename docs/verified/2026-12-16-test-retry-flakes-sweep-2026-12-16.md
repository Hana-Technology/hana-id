# Verified on 2026-12-16: `test/retry-flakes-sweep-2026-12-16`

- `docs/roadmap.md`: Test stability row: the three tests' causes and fixes checked against the diff (reviewed-programs, ledger-check and lib/ledger-check.ts, handlers.ts timedCall, login.ts and lookup.ts) and the before/after runs (20 forced-timeout runs each, 10 held-thread runs each, 12 runs at load 85 to 95) (not merged)
- `docs/api.md`: the request log's `audClient` … `audIssuer` row: never longer than `scope`, `chainGate` or `audience`, whose clocks start before their reads (handlers.ts timedCall, login.ts, fingerprints/lookup.ts) (not merged, not deployed)
- `docs/operations.md`: "Logs and latency", the lookup's `budgets` row: `audience`'s parts never more than it, checked against fingerprints/lookup.ts (not merged, not deployed)
