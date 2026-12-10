### D335. The partner console's route is `GET /api/orgs/:org/governance/pending-upgrades`, checked against the membership twice
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/console/src/governance.ts`
  (`pendingUpgradesRoute`, not routed until C10), `ConsoleRpc.pendingUpgrades` · Source: spec §Console BFF routes
  (`GET /api/governance/pending-upgrades`, role "session"), build plan C14
- Decision: the route sits under the org (any member, any role) rather than at the spec's org-less path: every
  ConsoleRpc call is charged to an org and refuses `org_legacy`, and every other console read is under `:org`. The
  handler checks the membership again (a `members` row, the user not disabled) behind C10's session check, so a
  member of another org, an unknown org or a disabled user gets 404 with no RPC call. The answer is contract-wide (the
  same for every org). Cost 2 in the org's budget (the snapshot's D1 batch when the 10 s snapshot is stale).
- Why: the safest reading of "the pending-upgrades page in the partner console" with ConsoleRpc's org rules intact.
- Rejected: the org-less path with an implicit org (the first membership: arbitrary for a member of several).

