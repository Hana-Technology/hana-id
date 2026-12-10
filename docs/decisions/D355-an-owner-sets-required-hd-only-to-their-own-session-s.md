### D355. An owner sets `required_hd` only to their own session's Workspace domain
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-10` (`apps/console/src/members.ts`
  `setOrgPolicy`) · Source: spec "Roles and permissions" (Org `required_hd`: owner, fresh sign-in)
- Decision: `org.policy` refuses a domain other than the acting session's `hd` (`conflict`, before the sign-in and again
  in the batch); null (no requirement) is always allowed. The change, the action's consumption and the `org.policy`
  audit row (`requiredHd`, the org's own domain) are one batch, which also revokes the sessions of members whose
  session domain doesn't match when this was their only active org.
- Why: setting another domain would lock the owner (and possibly every owner) out at their next request, leaving the
  org to Hana staff.
- Rejected: allowing any domain with a warning.

