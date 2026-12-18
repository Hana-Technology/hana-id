# Verified on 2026-12-18: `feat/console-coop-check`

- `docs/operations.md`: "The COOP check" (deploy console) and the COOP canary section's console note checked against `apps/deploy-console/src/release.ts`, `src/deploy.ts`, `src/server.ts` and `public/render.js` (argv, 5-minute limit, group kill, result lines, `coop-passed.json` fields, `/api/release/coop` guards); pnpm's filtered run turning exit 2 into 1 seen locally (not merged, not deployed)
- `docs/architecture.md`: the deploy-console row's COOP check sentence checked against `apps/deploy-console/src/release.ts` (not merged, not deployed)
