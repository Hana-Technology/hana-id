# Verified on 2026-12-18: `chore/deps-ws-zod-semver`

- `docs/operations.md`: "Dependency advisories" checked against `pnpm -r why` (with and without `--prod`) for ws, semver and zod after the new `pnpm-workspace.yaml` overrides, and `pnpm deps:audit` (16 advisories, 16 triaged, 0 failing) (not merged, not deployed)
- `docs/security.md`: OPER-9 checked against the same overrides and the open Dependabot alerts #68, #71 and #53 (not merged, not deployed)
