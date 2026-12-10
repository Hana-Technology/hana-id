### D29. Invite-only sign-up
- Date 2026-10-27, reconfirmed 2026-10-28 · Status: confirmed, not built; amended by D89 (owners invite teammates
  too) · Source: `docs/context.md` "Batch C decisions"; conversation
- Decision: no public sign-up. A Hana admin issues email-bound, single-use, expiring invites (stored hashed); sign-in
  with Google through the console client; no accepted invite means refused. `public_registration` stays off.


Superseded by: `docs/batch-c-spec.md` "Invites": Hana invites each org's first owner; owners invite viewers and owners, a new owner waits 24 h as a viewer (D89) (was: Only Hana staff issue invites (D29))
