# Verified on 2026-12-17: `feat/passkey-early-lookup-parallel`

- `docs/architecture.md`: the passkey sign-in's instant sign-in, the early check's step 1 and "Measuring the load" checked against `login.ts` `passkeyLogin`/`holdEarlyLookup`, `early-held.ts`, `early-signin.ts` `EarlyStartInput.held` and `vault.ts` (the held lookup beside the check, released only for the proof that passed, dropped unseen otherwise; the `earlyLead` timing; D1152) (not merged, not deployed)
- `docs/security.md`: the early part's rules gain the held passkey lookup (D1152): what is sent before the check, what never is, and the tests that pin it (`early-passkey.test.ts`, `early-held.test.ts`) (not merged, not deployed)
- `docs/api.md`: `POST /v1/wallets/lookup` with a passkey proof checked against `apps/api/src/fingerprints/lookup.ts`, unchanged; noted that the vault now sends one candidate per ES256 key, one of which is refused at the proof check (not merged, not deployed)
- `docs/operations.md`: "Instant sign-in: timing the early display" gains how to read a passkey sign-in's marks and `earlyLead` since D1152 (not merged, not deployed)
- `docs/passkey-spec.md`: the D1088 paragraph notes D1152's held lookup (not merged, not deployed)
