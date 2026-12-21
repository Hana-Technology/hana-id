# Verified on 2026-12-22: `fix/ci-home-devices-detached`

- `apps/e2e/README.md`: the sentence on waiting for the wallet list checked against `frontPage` and `renderContent` in `packages/web/src/auth/home-page.ts` (the "Your account" group is drawn in the loading draw and drawn again when the list arrives) and against the wait in `tests/home-devices.spec.ts` (not merged, not deployed)
