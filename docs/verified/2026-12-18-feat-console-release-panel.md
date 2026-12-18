# Verified on 2026-12-18: `feat/console-release-panel`

- `docs/operations.md`: "The Release panel" (new, under "Simpler deploy") and the console port paragraph checked against `apps/deploy-console/src/release-panel.ts`, `src/server.ts` and `src/data.ts`: the git reads, the three fixed `gh` argvs with host and repo pinned, forks skipped, the develop base and head checks, the stamp's skipped, retried and earlier-failed steps, the fetch time, the env refusals, the hold label, the 30 s cache and minute refresh, no writes and no Merge button (not merged, not deployed)
- `docs/architecture.md`: the deploy console row now names the read-only Release panel and `feat/console-release-panel`, checked against the same code (not merged, not deployed)
