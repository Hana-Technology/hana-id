# Verified on 2026-12-21: `fix/ci-run2-timeouts`

- `apps/e2e/README.md`: the admin lanes' page-watch sentence checked against `PageWatch` in `apps/e2e/tests/admin-fixtures.ts` (the one Firefox line now let through: a cancelled font download, status 2152398850, of the console lane's own IBM Plex files; the pattern tried against the line CI run 50826122783 printed, and against another status, another origin and trailing text, which it refuses) (not merged, not deployed)
