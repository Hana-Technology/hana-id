# Verified on 2026-12-22: `feat/live-smoke-self-send-check`

- `docs/operations.md`: "Live smoke test" test calls page and checks list (self-send-<chain>, the budget's 14 planned against the cap of 12) checked against apps/live-smoke (src/calls.ts, runner/checks/preview.ts, preview-evidence.ts) and the local e2e stack's runner run; "Check after the deploy" re-read: the silent rule names a send to another address and a send to yourself shows the "nothing moved" card at any value (not merged, not deployed)
