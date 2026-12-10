### D266. Which email identity a Google address matches is the email issuer's word: accepted (extends D119)
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09, after reading the review's note (accepted risk) · Source: the batch 8b review (W-M1, W-L1); D119, D133, D139,
  D200
- Decision: the vault can't check google-match's answer about *which* email identity a Google address belongs to: only
  the issuer holds `K_sub`, and the address never reaches the vault. So a compromised issuer (Worker code or secrets)
  can: (case A, Google-hosted) mint an `auto_link` token joining a new Google user silently to an email wallet the
  attacker controls, so that user's first Google login opens the attacker's wallet; and answer `none` for a user who
  has an email wallet, so their Google login opens a second wallet. The vault's D133 checks still bind the token to
  this session, the chain's state and the judged join, and D139 still stops a case-B join without this popup's email
  step; the contract's link counter (D200) records every new link per scope and hour and the watchdog alerts on a
  burst. The defence is the issuer's key custody and code (D121: KMS, a second signer), not the vault.
- Why: matching needs the address, and the design keeps it with the issuer only (D119, D230).
- Rejected: sending the address to the vault (it would reach the partner's origin's frame); a second matcher for case
  A (a second holder of `K_sub`).

