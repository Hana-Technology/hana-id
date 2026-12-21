# Verified on 2026-12-21: `feat/live-smoke-runner`

- `docs/operations.md`: "Live smoke test" runner entry checked against `apps/live-smoke/runner/` (command, page server on 127.0.0.1:5176, kept profiles, ledger, budget and cool-down, verdicts, report, exit codes 0 to 3, --reset-profiles, the shared cool-down stamp, the private-folder rules) and its unit and local e2e tests (not merged, not deployed)
- `apps/live-smoke/README.md`: "The runner" checked against `apps/live-smoke/runner/` and `package.json` scripts `smoke:live` and `test:runner-e2e` (not merged, not deployed)
