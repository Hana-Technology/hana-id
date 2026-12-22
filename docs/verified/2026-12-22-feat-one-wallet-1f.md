# Verified on 2026-12-22: `feat/one-wallet-1f`

- `docs/api.md`: `GET /v1/app`'s `409 no_google_client` whatever else is on, never `google: null` or `no_login_method`, and the owner actions' `googleLeft`, checked against `handleAppConfig` and the console's `buildOwnerAction` and their tests (not merged, not deployed)
- `docs/operations.md`: the `409 no_google_client` Trouble row checked against `handleAppConfig`, the contract's at-once owner actions and `admin app:settings --google-web-client` (not merged, not deployed)
- `apps/console/README.md`: the wallet settings page's warning checked against `Scope.tsx`, `Action.tsx` and `google-left.ts` (not merged, not deployed)
