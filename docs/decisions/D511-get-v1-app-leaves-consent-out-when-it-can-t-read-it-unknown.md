### D511. `GET /v1/app` leaves `consent` out when it can't read it; `'unknown'` means the row isn't there
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h4` (`handlers.ts`)
- Decision: `consent` appears only on the vault's own read (`Origin: VAULT_ORIGIN`, `x-hana-consent`). `'unknown'` means
  this app has no such consent (or a malformed id, answered without a D1 read). A failed D1 read leaves the field out
  (and logs `consent_status_unavailable`), never `'unknown'`.
- Why: the spec has `'unknown'` clear the local consent, so a D1 blip must not read as one. H5: a missing `consent` is
  "no fresh answer": no auto-sign (popup) and the local consent stays.

