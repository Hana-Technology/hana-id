### D241. An owner invite to an existing org always gets a grant; its notice comes before acceptance
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`invites.ts` `issueInvite`, `acceptInvite`; `cron.ts`) · Source: spec
  "Invites and owner grants" ("an owner invite to an org that already has an owner also creates an `owner_grants`
  row"; "every grant notice carries a cancel link"; the first-owner exception), §Membership rules
- Decision:
  - Every owner invite to an existing org creates its `owner_grants` row at issue, whether or not the org has an owner
    then. Whether the new member waits is decided **at acceptance**, inside the acceptance batch: an org with a usable
    owner (role or matured grant, user not disabled) gives a viewer with `owner_from = accepted_at +
    ownerGrantDelayMs`; an org with none gives an owner at once and the grant `applied_at = owner_from = accepted_at`
    (the first-owner exception). A grant cancelled before acceptance leaves a viewer. A new-org invite has no grant
    (its acceptor is the first owner).
  - Such an invite has two blocking notices, listed separately by `pendingMemberNotices`: the invite's (the link to
    the invitee) and the grant's (with its cancel link, carrying the invite). Acceptance needs both acked, so the
    owners and contacts hold the cancel link before the 24 h can start.
  - Acceptance writes its `invite.accepted` audit row first and gates every other statement on it (D243), so two
    concurrent acceptances, even by one person in the same millisecond, give one member and one audit row. A probe statement before it aborts the batch when the request id already committed an acceptance (a reused id never runs the gated statements for another token), and the invite update re-checks the open-invite conditions.
- Why: deciding at issue would be wrong whenever the org's owners change between issue and acceptance (up to 7
  days); acceptance runs in one serialised batch, so the decision there is exact. Accepting before the grant's notice
  would start a wait nobody can cancel by link.
- Rejected: a grant only when the org has an owner at issue; one combined notice (`ackMemberNotice` takes one hash, and
  the two links go to different people).
- Amended by D343 (2026-11-04): a freeze undoes both notices of an open owner invite and the notice and clock of an
  accepted one's grant; after the unfreeze each is announced again, and an accepted invite's grant then waits the full
  delay from its new notice.

