### D243. StaffRpc readings: actors, the audit commit row, the last-owner rule, what the audit keeps
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/console/src/{staff-rpc,members,grants,invites,audit,sql}.ts`) ·
  Source: spec §RPC `StaffRpc` ("every method takes a Hana actor"), §Roles, §Invites, §Audit, §Sessions; D229 (the
  API's actor rule for `ackNotice`)
- Decision:
  - **Actors.** Staff writes take `hana` only; the reads the admin Worker's crons need (`listOrgs`, `getOrg`,
    `listMembers`, `pendingMemberNotices`, `auditSince`) also take `system`; `ackMemberNotice` takes `system` only, so
    a staffer can't make an invite link work or start a grant's wait by hand. `member` and `link` actors are
    `forbidden` everywhere (C10's owner actions reuse the same data functions with a member actor).
  - **One write, one batch, the audit row first.** Every console write inserts its `audit_log` row first, only while
    its guard holds, and gates every other statement on it, like `app_changes` in the API. Migration 0002 adds a
    unique index on `audit_log (request_id, action)`: a replayed request id aborts the batch, answered
    `already_applied` (same actor and target) or `conflict`. A write whose state moved between its read and its batch
    is `conflict` (retry). Cron rows use `cron-<run>-<target>` request ids.
  - **Codes the spec doesn't name.** `forbidden`: `org_legacy` (no members, no invites, can't be frozen). `not_found`:
    unknown org, user, invite or grant, or removing a non-member. `conflict`: a frozen org (no invites), the 11th open
    invite, a second open invite of the same address to an org, the last owner removed or demoted, a second promotion
    while one is pending, adding or promoting a disabled user (promoting added on 2026-11-04, branch
    `feat/batch-c-7-merge`: a disabled owner doesn't count, so it would leave an ownerless org looking owned).
    `bad_request` also covers an audit cursor, time or `seq` past 2^53 − 1 (the console writes them as SQL literals). `not_pending`: revoking or acking an ended invite, cancelling a
    grant that is cancelled, applied or past `owner_from`. A repeated ack with the same hash is a no-op; with another,
    `conflict`. A change to the role already in force writes nothing.
  - **Roles.** The last-owner rule and the first-owner exception count only usable owners (not disabled); a pending
    owner is a viewer. `setMember(viewer)` on a pending owner cancels the grant; on an owner, demotes (last-owner rule).
    `setMember(owner)`: through a grant when the org has another owner, at once when it has none. Removal cancels the
    member's live grants.
  - **Sessions** are revoked (`revoked_at`, purged 30 days later) on a removal, a demotion, an immediate promotion, a
    disable, and a freeze for members with no other active org; not when the cron records a matured grant (the role in
    force doesn't change then).
  - **What the audit keeps.** Details are allowlisted per action (`AUDIT_DETAIL_KEYS`, snapshot-tested): ids, roles,
    kinds, codes, times. The invitee's address is never in the audit trail (the invite row has it and is purged 90
    days after it ends; the audit is kept 5 years); `actor_email` is the acting staffer's or member's own; `ip_prefix`
    is the caller's /24 or /48. Logs carry ids and codes only, never an email, a sub, a token or a hash.
  - **Notices.** Each `pendingMemberNotices` entry lists the org's current usable owners; a promotion's grant also
    carries the promoted `member` (user id and email), additive like D226, so the admin Worker needs no second call.
- Why: the admin Worker is more trusted than the console (spec §Security model), but the notice must fail closed even
  against a staff mistake, as in D229; the rest makes the spec's rules exact under concurrency and replays.
- Amended by D343 (2026-11-04): `freezeOrg` also pauses the org's pending invites and owner grants in its batch, and
  `pendingMemberNotices` / `ackMemberNotice` skip and refuse (`not_pending`) a frozen org's notices.

