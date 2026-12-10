### D281. The feed: digests per org, what is skipped, who gets them, where the cursors start
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/feed.ts`, `ops.ts` · Source:
  spec §Email (Feed), §Audit
- Decision:
  - Rows are read in pages of 50 after the cursor (`feed.app_changes.seq`, `feed.audit_log.seq` in `ops.state`) and
    sent as **one digest per org and source per run**. The cursor moves past a page only up to the first row of the
    first org whose digest wasn't accepted (at least once, never a gap).
  - **Recipients**: the org's security contacts; an org with none, or a row with no org, goes to the alias instead so
    nothing is mailed to nobody. `org.security_contacts` rows also go to the old and the new contacts. Security events
    go to the alias and the org's contacts and are marked with `markSecurityEventNotified` (the API's `notified_at` is
    their cursor).
  - **Skipped** (a blocking notice or another row covers them): `origin.proposed`, `policy.proposed`,
    `raw_sign.proposed`, `change.announced`, `invite.notified`, `owner_grant.notified`, `change.link_cancel`, and the
    sign-in rows (`auth.*`, `session.*`) left to C9's hourly bulk refusal digest. **Everything else is emailed**, so a
    new kind is never silent.
  - ~~The cursors start at 0: the first run walks the whole history (legacy rows have no contacts, so their digests go
    to the alias) and catches up within a few runs.~~ **Amended by D344** (2026-11-04, confirmed by the user): a cursor
    with no row starts at the source's current position, silently.
- Why: a digest per org keeps the mail volume and the run budget bounded; a skip-list fails loud where an allow-list
  would fail silent.
- Rejected: seeding the cursors at the current maximum on first run (loses rows written between the deploy and the
  first run). *(Taken after all by D344: emailing the whole history was the worse failure.)*


Superseded by: `apps/admin/src/feed.ts`: A cursor with no row starts at the source's current position, read silently; only later rows are emailed (D344) (was: The admin feed's cursors start at 0, so its first runs email the whole history (D281))
