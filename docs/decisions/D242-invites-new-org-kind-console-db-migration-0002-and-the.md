### D242. `invites.new_org_kind` (CONSOLE_DB migration 0002) and the passkey gate's count
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/console/migrations/0002_invites_kind_audit_request.sql`,
  `invites.ts`) · Source: spec §RPC `issueInvite({…, kind?})`, §Deferred (the passkey gate), §`CONSOLE_DB` (the invite
  row has no kind; the acceptance SQL inserts the org with the default kind)
- Decision: migration 0002 adds `invites.new_org_kind` (`partner` | `internal`, set exactly with `new_org_name`, by
  triggers; the default `partner`), and acceptance creates the org with it. The gate refuses `issueInvite` with
  `newOrgName` and `kind = 'partner'` with `passkeys_required` while `PASSKEYS_SHIPPED` (a build constant, false) is
  false and either a `partner` org other than `org_legacy` exists or an **open** new-partner-org invite does; the check
  is inside the insert's guard, so two concurrent issues can't both pass. Internal orgs, and invites into existing
  orgs, never count.
- Why: without the column `kind` would be lost at acceptance; without counting open invites, two first-partner invites
  issued before either is accepted would make two partner orgs.
- Amended by D698 (2026-11-11, confirmed by the user): the gate is lifted on testnet only (the console's `NETWORK`
  exactly `testnet`); every other network, and a missing `NETWORK`, keeps it as above.

