# Verified on 2026-12-21: `fix/ci-next-runs-finish`

- `docs/operations.md`: the CI bullet in "CI and git" now says a newer push cancels an older run only on a PR; runs on pushes to `develop`, `next` and `main` finish and newer pushes wait. Checked against `concurrency` in `.github/workflows/ci.yml` (not merged, not deployed)
