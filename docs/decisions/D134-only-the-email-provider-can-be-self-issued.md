### D134. Only the email provider can be self-issued
- Date 2026-10-30 · Status: built (`feat/email-login-1`), from the review (LOW-3)
- Decision: `mark_self_issued` accepts only `SELF_ISSUABLE = ["email"]` (`Only the email issuer can be self-issued`).
  Another provider needs a governed upgrade.
- Why: marking is one way. An owner could remove Google's keys and mark `google` self-issued, which would stop every
  Google login until a governed upgrade. The email provider name is frozen anyway (it is in every email path).
- Rejected: a governance delay on marking (more machinery for a provider list that is one name).

