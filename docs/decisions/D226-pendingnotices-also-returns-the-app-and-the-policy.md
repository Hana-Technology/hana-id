### D226. `pendingNotices` also returns the app and the policy
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/changes/lifecycle.ts`) · Source: spec §RPC
  (`pendingNotices` → `{change, contacts}`) and §Notice and cancel (the notice describes the app, the origin or the
  policy's contracts, functions and limits)
- Decision: each notice also carries `app: {id, name, orgId, scopeId, environment}` and, for a `policy_set`, `policy`
  (the canonical JSON, parsed). The change view alone has only the `policyId`. The fields are additive, so the admin
  Worker builds the notice without a second call per change. Changes of a deleted app are never listed.

