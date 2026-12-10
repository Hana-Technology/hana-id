### D343. Freezing an org pauses its pending owner grants and invites; a paused grant is re-confirmed, not resumed
- Date 2026-11-04 · Status: confirmed by the user (2026-11-04, on C7's review findings; the choice between a paused
  clock and a re-confirmation was left to the build, which took re-confirmation as the safer) · Built on
  `feat/batch-c-10` (`apps/console/src/members.ts` `freezeOrg`, `invites.ts` `pendingMemberNotices`,
  `ackMemberNotice`, `cron.ts` `applyGrants`; tests in `apps/console/test/owners.test.ts` "a freeze pauses …") ·
  Amends D241, D243
- Gaps it closes (C7 review): a pending owner grant kept maturing while its org was frozen (ownership is a predicate on
  `owner_from`, and the hourly cron recorded it); invites issued before a freeze were still announced during it and
  became usable after an unfreeze.
- Decision:
  - **Grants.** In the freeze's own batch, every live grant still inside its wait or not yet announced loses its
    notice and its clock (`notified_at`, `cancel_token_hash`, `owner_from` cleared), so it can't mature while frozen.
    After the unfreeze it is listed by `pendingMemberNotices` again (an accepted owner invite's grant too) and, once
    every send of the new notice is accepted, waits the **full** `ownerGrantDelayMs` from that ack. The emailed cancel
    link stops working meanwhile (the grant can't mature, so nothing needs cancelling by link; owners and staff still
    can) and works again after the new notice (the token is deterministic per grant). A grant whose `owner_from` had
    already passed before the freeze had matured: its member stays an owner by predicate, and the cron records it only
    once the org is active again (`applyGrants` skips frozen orgs).
  - **Invites.** In the same batch every open, announced invite of the org loses its notice (`token_hash`,
    `notified_at` cleared), so its link stops working at once; while frozen no invite of the org is listed or acked
    (`not_pending`), and acceptance already required an active org. After the unfreeze each is announced again
    (invitee, every owner, the contacts, the alias) before its link works; its 7 days keep counting from creation.
- Why re-confirmation over a paused clock: a freeze is Hana's response to a suspected compromise or dispute, so what
  was pending at the freeze may be what prompted it; a fresh notice to every owner, the contacts and the alias, and a
  full wait after it, gives them the whole window again, and needs no stored "time already waited" (a paused clock
  would need a new column and a resume rule, and would let a grant mature soon after an unfreeze nobody re-noticed).
- Rejected: a paused clock (above); cancelling or revoking everything pending at a freeze (destroys legitimate
  invites and grants for a freeze that turns out to be precautionary); leaving announced invites usable after an
  unfreeze (nobody is told again that they are live).

