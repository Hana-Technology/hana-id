### D283. `StaffRpc.getOrg` also returns the org's live owner grants
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/console/src/views.ts` `grantsOf`,
  `staff-rpc.ts` · Source: spec §RPC (`getOrg` → org, members, invites), §Admin BFF routes ("pending invites and
  grants", cancel by id)
- Decision: an additive `grants` field (`OwnerGrantView[]`, not cancelled and not applied, newest first, at most 100;
  never `cancel_token_hash`). The admin's members screen cancels a grant by its id from it.
- Why: members carry `pendingOwnerFrom` but no grant id, and a grant not yet acked or of an unaccepted invite has no
  member at all.

