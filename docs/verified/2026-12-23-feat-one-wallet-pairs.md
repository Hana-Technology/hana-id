# Verified on 2026-12-23: `feat/one-wallet-pairs`

- `docs/operations.md`: `one-wallet:pairs`, what each line counts, when a count says it is not complete and what it can miss, against `scripts/lib/admin-one-wallet-pairs.ts`, its tests, the issuer's `src/directory.ts` and the contract's `get_identity`; never run against a real environment (not merged, not deployed)
- `docs/security.md`: `one-wallet:pairs` reads the user directory too and prints counts only, against `scripts/lib/admin-one-wallet-pairs.ts` and its privacy test (not merged, not deployed)
- `docs/api.md`: the same reader of `user_emails` (not merged, not deployed)
