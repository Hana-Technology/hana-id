### D279. Blocking notices: one message per recipient, who gets what, when the ack happens
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/notices.ts`, `mail.ts`,
  `email/` · Source: spec §Email, §Notice and cancel, §Invites and owner grants
- Decision:
  - Every email is **one message per recipient** (no contact sees another's address), each with a Resend
    `Idempotency-Key` of sha256(purpose ‖ recipient), so the retry of a notice after one failed send doesn't deliver
    the accepted ones twice (within Resend's 24 h). "Every send accepted" means every recipient's message got a 2xx
    with a message id. **Amended by D401 (2026-11-05):** SendGrid, accepted = `202`; no idempotency key, so the same
    sha256 keys a per-isolate memo of accepted messages (24 h) instead, and a repeat is possible, a skip never.
  - `change_pending`: the alias and every contact of the org (from `pendingNotices`), link
    `<console.origin>/cancel/<id>#t=<T>`; then `ackNotice` with b64url(sha256(T)).
  - `member_invite`: the notice to every current owner (`pendingMemberNotices.owners`), the org's contacts
    (`getSecurityContacts`) and the alias; **then**, only if all of those were accepted, the invitee's link
    `<console.origin>/invite#t=<T>`; then `ackMemberNotice`. A new-org invite has no owners or contacts: the alias and
    the invitee. Contacts that can't be read (the API down) hold the notice back (fail closed).
  - `owner_grant`: every owner, the contacts and the alias, with `<console.origin>/cancel-owner/<id>#t=<T>`.
  - Nothing is acked when `EMAIL_API_KEY`, `CANCEL_LINK_KEY` or `INVITE_LINK_KEY` is missing or not 32 bytes of
    base64. Link keys are base64 (or b64url) of 32 random bytes in `.secrets/<env>/`.
  - The invite notice names no request country: `InviteView` carries none (the console records the country in its
    audit row only). The org's name comes from `StaffRpc.getOrg`, once per org and run.
- Why: the spec's fail-closed rule is about acceptance by the provider, so a per-recipient view is what can be
  checked; sending the invitee last keeps a working-looking link from leaving while the owners weren't told.


Superseded by: `packages/sendgrid`; `docs/operations.md` "Admin Worker" step 2, "Watchdog service": SendGrid for every Hana email through one shared adapter, each Worker its own Mail-Send-only key (admin `EMAIL_API_KEY`, watchdog `SENDGRID_API_KEY`); no provider idempotency: a per-isolate memo of accepted messages, a repeat possible, a skip never (D401) (was: D87: the admin Worker's notices and the watchdog's alerts through Resend, each with its own Resend key; D279: a Resend `Idempotency-Key` per message, so a retry within 24 h isn't delivered twice)
