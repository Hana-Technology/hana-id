# Verified on 2026-12-21: `feat/live-smoke-window-checks`

- `docs/operations.md`: "Live smoke test" checks list (window-reload, window-close, window-try-again: bounds, order, verdicts, never retried) checked against `apps/live-smoke/runner/checks/window-checks.ts` and `window-rules.ts`, and run against the local e2e stack (not merged, not deployed)
- `apps/live-smoke/README.md`: the runner's check list checked against `runner/checks/index.ts` (not merged, not deployed)
