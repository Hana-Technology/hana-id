# Verified on 2026-12-22: `feat/one-wallet-1a`

- `docs/security.md`: the case B row checked against `handleVerify` and `handleGoogleMatch`: lapsed match records are kept, never offered, and left out before the newest four are taken; `test/google-match.test.ts` fails on the old code (not merged, not deployed)
- `docs/api.md`: `verify`'s case B and the issuer D1's `email_hints` retention checked against the same code: the only statements on the table are one read and one upsert, no delete (not merged, not deployed)
- `docs/architecture.md`: the issuer D1 row: `email_hints` is kept with no end date (not merged, not deployed)
- `docs/operations.md`: "Retention", "An erasure request" and "Lifting D248" checked against `scripts/lib/admin-retention.ts` and `scripts/lib/uid-erase.ts`, which never touch `email_hints`; `uid-erase`'s plan now prints that, with a test (not merged, not deployed)
- `docs/mainnet-readiness.md`: 9.8 gains the open question of erasing match records (not merged, not deployed)
