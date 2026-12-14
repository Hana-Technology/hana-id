# Verified on 2026-12-14: `fix/consent-allowed-after-saved`

- `docs/architecture.md`: the consent window's Allow answered only after the register and store (`requestConsent` `saved`, `not_recorded` → `NOT_ALLOWED_TEXT`), the 15 s register timeout and the revokes after it, checked against `approvals.ts`, `vault.ts` `askConsent`/`registerWithin`/`revokeUnconfirmedConsent` and `approve-page.ts` (D1064; not merged, not deployed)
- `docs/security.md`: register-before-use row and the approval-window bullet updated for D1064 (timeout, unknown outcome revoked and never stored, failed revoke logged, "Allowed" only after the save), checked against `vault.ts` and the vault and joined tests (not merged, not deployed)
- `docs/integration.md`: `requestAutoApprove()` rejects within about 15 s of the press when the API doesn't answer, and the window says "Allowed" only once the consent is saved, checked against `vault.ts` (D1064; not merged, not deployed)
- `docs/operations.md`: deploy order note for D1064's `not_recorded` (an older page drops it and stays on "Still checking"), checked against `packages/core/src/protocol.ts` and `approve-page.ts` (not merged, not deployed)
