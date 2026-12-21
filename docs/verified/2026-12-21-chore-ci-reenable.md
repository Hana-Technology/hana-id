# Verified on 2026-12-21: `chore/ci-reenable`

- `docs/operations.md`: "CI and git" checked against `.github/workflows/ci.yml`, `scripts/ci-changes.mjs` and `apps/e2e/playwright.config.ts` on this branch: Playwright one job per browser from `playwright_browsers` (55 min each, report `playwright-report-<browser>-<attempt>`), TypeScript 45 min, sandbox e2e 60 min, the stack's 5-minute start on CI; the first switch-on steps (settings, budget, `gh workflow enable`, `gh workflow run CI --ref next`, `gh run view --log-failed`) and their unverified risks; the nightly bullet replaced (`origin/develop`'s `ci.yml` read 2026-12-21: no `schedule`); not run on a runner, not merged
- `docs/go-live-after-freeze.md`: 5.1's runbook reference renamed to "No nightly run any more" (the bullet it named was replaced); nothing else checked
- `docs/README.md`: the `operations.md` row's CI part names the first switch-on steps and D1203
