# Verified on 2026-12-16: `feat/passkey-instant-signin`

- `docs/architecture.md`: the passkey sign-in's instant sign-in line, the early check's start for a passkey and the `early` timing (D1088), checked against `packages/web/src/vault/login.ts` `passkeyLogin`, `early-signin.ts` `releasedAt` and `vault.ts`, and `packages/web/test/vault/passkey-early.test.ts` (not merged, not deployed)
- `docs/api.md`: `POST /v1/wallets/lookup` with a passkey proof in `jwt`, its order and refusals (D1088), checked against `apps/api/src/fingerprints/lookup.ts` `passkeyToken` and `apps/api/test/passkey-lookup.test.ts` (not merged, not deployed)
- `docs/security.md`: the lookup's passkey proof checks and the vault's passkey early part under decision 4 (D1088), checked against `lookup.ts`, `login.ts` and both new test files (not merged, not deployed)
- `docs/passkey-spec.md`: instant sign-in for a passkey by the token's record, the reserved bytes still zero, no contract change (D1088), checked against `contracts/hana-signer/src/fingerprints.rs` and the new test in `src/tests/email/passkeys.rs` (not merged, not deployed)
- `apps/smoke/README.md`: the `loading` and `early` timings that are added only while the record has room, checked against `packages/core/src/timings.ts` `LOGIN_TIMING_IF_ROOM` (not merged, not deployed)
