# Verified on 2026-12-17: `fix/vitest-ontaskupdate-timeout`

- `docs/operations.md`: "A test never blocks its vitest worker for long" checked against vitest 3.2.7's worker RPC (birpc's 60 s default, `rpc.-pEldfrD.js`, the runner's fire-and-forget task updates), vitest 4.1.12's (`timeout: -1`), a reproduction (four synchronous 17 s tests fail the run with the same error; the same awaited pass) and `scripts/test/contract-test-only.test.ts` with `sources-read-child.ts` (92 passed; the worker's longest event-loop block 0.55 s at load 30) (not merged, not deployed)
