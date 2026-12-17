# Verified on 2026-12-17: `chore/vitest4-scripts-console`

- `docs/hackathon.md`: the dependency table's `vitest` 4.1.12 for tests checked against every package.json and pnpm-lock.yaml: `scripts`, `apps/deploy-console`, `packages/console-core` and `packages/env` moved from ^3.2.0 (3.2.7) to 4.1.12, so no package resolves vitest 3 any more (not merged, not deployed)
- `docs/operations.md`: "A test never blocks its vitest worker for long": now says every package is on vitest 4.1.12 (no timeout on a worker's task updates) and that vitest 3 had the 60 s limit; the await rule is kept (not merged, not deployed)
