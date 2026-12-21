# Verified on 2026-12-22: `fix/ci-round4`

- `docs/operations.md`: "CI and git" gains the rule for timed console page tests (wait for the counted re-read itself; set the change's time at the page's first read), checked against `apps/console/web/test/ux.test.tsx`, `c10.test.tsx` and `email.test.tsx` and `useReloadAt` in `apps/console/web/src/pages/Apps.tsx`; tests only, no page changed (not merged, not deployed)
- `apps/e2e/README.md`: the paragraph on closing a window only once it shows its last screen, checked against `tests/signin-first.spec.ts` and `tests/passkey-backup-signin.spec.ts` and the trace of CI run 50864059661; tests only, no page changed (not merged, not deployed)
