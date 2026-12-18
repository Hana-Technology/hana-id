# Verified on 2026-12-18: `test/console-ready-signal`

- `docs/operations.md`: the deploy console's stop-signal paragraph (one Ctrl-C arriving twice while it deploys, Ctrl-C again after a second quitting with 130) and the signing steps' Stop at the question, checked against `onStopSignals` in `apps/deploy-console/src/data.ts`, `stop` in `src/deploy.ts` and the tests: unchanged, test-only branch (the signal tests wait for a ready file instead of a fixed sleep; a new test that Propose, Approve and Execute refuse Stop away from their question) (not merged, not deployed)
