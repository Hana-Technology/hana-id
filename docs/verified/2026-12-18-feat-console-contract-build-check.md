# Verified on 2026-12-18: `feat/console-contract-build-check`

- `docs/operations.md`: "Watching it: the deploy console" and the new "Build and Check from the console" checked against apps/deploy-console/src/contract-run.ts, contract-kinds.ts, deploy.ts, server.ts, data.ts and public/render.js; "Upgrading the contract" points to them; cargoBuildWasmAsync in scripts/lib/deploy-run.ts and contractPrepare's awaited build checked (not merged, not deployed)
- `docs/architecture.md`: the apps/deploy-console row names Build and Check (src/contract-run.ts) and the operations section for them (not merged, not deployed)
