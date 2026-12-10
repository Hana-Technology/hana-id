### D356. The role matrix as built: frozen orgs keep exactly the cancels and the kill switches
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-10` (`apps/console/src/writes.ts`
  `ROUTES`, `runOrgRoute`; `test/writes.test.ts` "the role matrix") · Source: spec "Roles and permissions", "Console BFF
  routes"
- Decision: every signed-in write route declares its role (`owner`) and whether a frozen org allows it. Open while
  frozen: removing an origin, turning the policy or raw signing off, suspending, revoking a key, cancelling a guarded
  change, revoking an invite and cancelling an owner grant; refused (`403 org_frozen`): every step-up, rotating or
  creating a key, renaming, the logo, the policy check and `execute_change` (applying a change, not stopping one). A
  viewer, a pending owner included, is `403 forbidden` on every owner route; a member of another org, or a session whose
  domain doesn't match `required_hd`, is `404`. `member.role` and `member.remove` act only on existing members (an owner
  adds people by invite; staff's `setMember` still adds). Every ConsoleRpc write writes an outcome audit row after the
  RPC returns, like the logo (C11).
- Why: a freeze stops changes but must never stop an owner turning something off; a test lists every route so a new one
  has to choose.
- Rejected: allowing `execute_change` in a frozen org (it makes a pending change take effect).

