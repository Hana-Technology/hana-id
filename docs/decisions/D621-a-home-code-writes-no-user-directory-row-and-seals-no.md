### D621. A Home code writes no user-directory row and seals no address
- Date 2026-11-10 · Status: built; **confirmed by the user 2026-11-10** · Built: `homeVerified`
- Decision: `verify` of a Home challenge answers `{idToken}` only: no `sealedEmail`, no case B, no `user_emails` row. The issuance row and the daily counts name `hana-home`.
- Why: a Home sign-in is no app's login; the directory rows are per app (D269) and email sharing is per app (D438).

