# Verified on 2026-12-23: `fix/one-wallet-server-findings`

- `docs/api.md`: the quota's place given back, `would:unavailable`, the `trial` mode and `google-seen`'s cap against `apps/api/src/login.ts`, `apps/api/src/one-wallet.ts`, `apps/email-issuer/src/one-wallet.ts`, `apps/email-issuer/src/limits.ts` and their tests (not merged, not deployed)
- `docs/architecture.md`: "One wallet per person: the API's side" (refused is free, the switch's order, report's count) against `apps/api/src/one-wallet.ts` and `scripts/lib/admin-one-wallet.ts` (not merged, not deployed)
- `docs/security.md`: the app's quota and refused sign-ins, the environment's name for `off`, `reset` and `report` from `on`, `google-seen`'s cap and what filling it holds up against the code and tests (not merged, not deployed)
- `docs/operations.md`: "One wallet per person" against `scripts/lib/admin-one-wallet.ts`; "Restoring a D1 database" (the two resets, the email service's D1) and the API's three rollback floors against the migrations, `scripts/admin.ts` and `apps/email-issuer/scripts/gen-wrangler.ts`; no restore was rehearsed (not merged, not deployed)
- `docs/playbooks.md`: `d1-data-loss` (the two resets) and `one-wallet-check` (the name in production, `on`'s order) against `scripts/lib/admin-one-wallet.ts` (not merged, not deployed)
- `apps/email-issuer/README.md`: `run deploy` requires the latest migration, against `package.json` and `packages/env/src/require-migrations.ts` (not merged, not deployed)
