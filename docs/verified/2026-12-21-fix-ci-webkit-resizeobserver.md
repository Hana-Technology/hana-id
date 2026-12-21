# Verified on 2026-12-21: `fix/ci-webkit-resizeobserver`

- `apps/e2e/README.md`: the home-sign-ins passage on what fails a sign-in-origin page, against `watchAuthPages` in `apps/e2e/tests/home-sign-ins.spec.ts` (the two console lines and the one uncaught message, each matched exactly) and `failOnFlakyTests` in `apps/e2e/playwright.config.ts`; the spec run on WebKit, Chromium and Firefox locally (not merged, not deployed)
