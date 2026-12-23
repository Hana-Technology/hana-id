# Verified on 2026-12-22: `feat/one-wallet-1c`

- `docs/api.md`: `IssuerRpc`, `/v1/app` `oneWallet`, `/v1/login`'s check before a new wallet with its states and refusals, `/v1/sessions` and `/v1/derive` on wallets that exist only, Home's `home_no_wallet`, the :31 job, migration 0062's tables and the log events, against `apps/api/src/one-wallet.ts`, `one-wallet-job.ts`, `login.ts`, `handlers.ts`, `session-standing.ts`, `home/login.ts` and their tests (not merged, not deployed)
- `docs/architecture.md`: new "One wallet per person: the API's side"; the `EMAIL_ISSUER` binding against `apps/api/scripts/gen-wrangler.ts`; the smoke row (not merged, not deployed)
- `docs/security.md`: the issuer's four read-only lookups against `apps/api/src/issuer-apps.ts`; the check's guarantees and limits against `one-wallet.ts`, `relayer-pool.ts`, `relayer-key.ts`; the binding (not merged, not deployed)
- `docs/operations.md`: new "One wallet per person" against `scripts/lib/admin-one-wallet.ts` (what `on` refuses) and `one-wallet-job.ts` (its alerts); the cron's call table with :31 against `test/cron-budget.test.ts`; the API requires migration 0062; the issuer binding (not merged, not deployed)
- `docs/playbooks.md`: regenerated with the new `one-wallet-check` playbook (packages/playbooks `incidents.ts`) (not merged, not deployed)
- `docs/mainnet-readiness.md`: 9.8 names the check's records at the issuer and the API's list, against migrations 0007 and 0062 and `one-wallet-job.ts`'s pruning (not merged, not deployed)
