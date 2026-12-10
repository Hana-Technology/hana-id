### D227. Keys and no-op writes
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/changes/keys.ts`, `settings.ts`, `suspension.ts`,
  `admin.ts`) · Source: spec "Keys" ("at most 5 unrevoked keys", rotate, revoke) and §RPC result types
- Decision: "unrevoked" for the 5-key limit means `revoked_at` NULL, so a key in its rotation grace doesn't count, and
  rotation never hits the limit. "The last valid key" and what revoke accepts count keys still valid now (a rotating
  key still logs users in): two counts on purpose. Only an unrevoked key can be rotated (a rotating or revoked one is `conflict`). A
  key in its grace can be revoked at once. Revoking the app's last valid key answers `{ok: true, warning:
  'last_key'}` (the spec's "warns"). A write that would change nothing writes nothing and answers the current state
  (a bit already set, nothing to turn off, the same settings, logo or contacts), with no ledger row. The breaker still
  counts the call (D93 Q21: per call).

