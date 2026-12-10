# Verified on 2026-12-10: `fix/passkey-cancel-window`

- `docs/api.md`: "Removing a passkey": step 6 and the table of what can refuse a cancel: a cancel is counted 5 a day per waiting removal, epoch and sign-in, not per wallet (per sign-in after the security review of PR 334); the count-only log line `passkey_removal_cancels_high`; a cancel certainly not executed is taken back; a refused hit is never counted; checked against `apps/api/src/retire.ts`, `rate-limiter.ts` and `apps/api/test/retire.test.ts` (D1022; not merged, not deployed, unreachable below contract layout v7)
- `docs/security.md`: "Removing a passkey at the API and the email issuer", "A cancel can't be held shut by someone else": the count per removal, epoch and sign-in and why a wallet-wide one could be used up (D1022; not merged, not deployed)
- `docs/operations.md`: "Removing a passkey: the API's part", "Watching it": the log line `passkey_removal_cancels_high` (D1022; not deployed)
