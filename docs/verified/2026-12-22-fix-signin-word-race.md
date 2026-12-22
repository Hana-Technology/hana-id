# Verified on 2026-12-22: `fix/signin-word-race`

- `docs/operations.md`: the `why-word-unwritten` row against `useWord` in `packages/web/src/vault/login.ts` (the 1 s limit, then the wait for google-match), and "CI and git", the bullet on tests on a busy machine: `patientVault` and `waitWordRemembered`, against `signin-no-email-wait.spec.ts` run with a late store write, a late provider answer and a late remembered word (tests and docs only)
