### D484. The exit uses a new, dedicated Google client, in the same Google Cloud project as the shared client
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** (the reason below is the user's correction of the design's) ·
  Not built (batch H6) · Settles D474's open point for H6 · Source: `docs/hana-home-h6-design.md` section 1
- Decision: the exit uses a new, dedicated Google client in the same Google Cloud project as the shared client. Its only
  redirect can be Home's page.
- Options: (a) a new, dedicated client; (b) reuse the shared client.
- Why (a), precisely: a dedicated client adds no security boundary on Google's side and doesn't defend against a
  compromised Hana page. It exists so the contract can tell an exit from a normal login, by `aud`: partners' turning off
  shared login keeps meaning something, and the session limits (D486), the alert counter (D487) and the emergency removal
  (D483) apply to exits only.
- Condition: that Google's `sub` is the same across clients is Google's behaviour, not this code's. It must be confirmed
  live with the real client before use (one spike with two accounts is the only evidence so far, `docs/context.md`).

