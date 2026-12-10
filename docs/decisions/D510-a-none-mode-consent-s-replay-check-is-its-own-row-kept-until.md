### D510. A 'none'-mode consent's replay check is its own row, kept until the consent expires
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h4`
  (`apps/api/src/vault/consent-store.ts` `pruneConsents`) · Amends the Home spec's "revoked more than 1 h ago" for rows
  with no share
- Context: the H1 message layout (`utf8("consent") ‖ consentId ‖ policyId ‖ expiresAtMs ‖ parentOrigin`, with
  `shareId` 0×16 and `counter` 0 in 'none' mode) has no nonce and no counter. A share counter makes a 'session'-mode
  message single use for good. In 'none' mode only `consent_id` (the PRIMARY KEY) stops a repeat, and the spec's prune
  would have removed it an hour after a revoke while the signed message could still pass `expiresAtMs > now`, so a
  captured register could have re-created a consent the user had stopped.
- Decision: the hourly prune deletes a consent past `expires_at`, or a `share_id IS NOT NULL` consent revoked over an
  hour ago. A revoked 'none'-mode row stays until its `expires_at` (at most the session's end).
- Options: (a) this; (b) a limiter marker per consent (one more Durable Object call on every register, and a marker held
  for up to 24 h); (c) a nonce in the layout (changes H1's frozen vectors, for no gain over (a)).
- Why (a): no new write, no new call, and the row still lives no longer than a session plus an hour, which is the
  privacy promise. Narrow-only either way: a replay could only have made a row read `active`, never let the vault sign
  without its sealed consent.
- Amended 2026-11-09 (H4's security review): the per-share window (10/min, the session key in 'none' mode) is spent only after the signature verifies, in both request functions, so an unsigned request can't burn a user's window. The per-IP limit stays first, before the body, so signature checks are capped.

