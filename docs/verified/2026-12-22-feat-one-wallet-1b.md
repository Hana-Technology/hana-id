# Verified on 2026-12-22: `feat/one-wallet-1b`

- `docs/api.md`: the email service's `google-seen` and three private routes, google-match's `confirmed`, `check` and `address`, `verify`'s two sources of Google accounts, 0007's tables and the step times, against `apps/email-issuer/src` and its tests (D1230; not merged, not deployed, nothing calls the new routes yet)
- `docs/security.md`: the issuer's table: one wallet per person, `google-seen`, the 180 days only while the check is not on, what reads the user directory (D1230; not deployed)
- `docs/architecture.md`: the email issuer's row and its D1's tables with 0007 (D1230; not deployed)
- `docs/operations.md`: only the "What it doesn't erase" line: `uid-erase` has no line for `google_addresses` and `wallet_marks` (D1230)
- `apps/email-issuer/README.md`: `src/one-wallet.ts`, the routes, migration 0007 and the three new test files (D1230; not deployed)
