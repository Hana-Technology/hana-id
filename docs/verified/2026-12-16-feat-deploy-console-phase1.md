# Verified on 2026-12-16: `feat/deploy-console-phase1`

- `docs/operations.md`: "Simpler deploy" gains "Watching it: the deploy console" (D1086): what each section shows and which scripts/lib function reads it, checked against apps/deploy-console/src (landed.ts, contract.ts, runs.ts, wrangler-read.ts, server.ts); the run records in .secrets/<env>/runs/ checked against scripts/lib/run-record.ts and the CLIs; deploy:env's step logs now in the run's folder, not the temp directory, checked against scripts/lib/deploy-env.ts (not merged, not deployed)
- `docs/architecture.md`: the apps table gains apps/deploy-console, checked against the app and its tests (not merged, not deployed)
- `docs/README.md`: the operations.md line names the deploy console and the run records (not merged)
