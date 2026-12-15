### D1081. A Sodax swap that pays someone else's account keeps today's red box
- Date 2026-12-15 · Status: **decided by the Tech Lead 2026-12-15** ("keep"; nothing to build) · Branch:
  `docs/sodax-foreign-receiver-keep`
- **Decision.** For a Sodax swap (piece C, PR 424, merged) whose payout goes to another account on Base or Stellar,
  the approval window keeps what it shows today: the red box ("Journear can't check what this does"), "Reject" first
  with piece 3 on, and no card. The approved line W8 ("This pays someone else, not you.", D1078) stays unused for that
  case. It still shows where the bytes alone prove it (a hub wallet, intent creator or source that isn't the signer's
  own; D1080 point 4). This settles the open product choice in D1080 point 4: the vault does not send a "someone
  else's receiver" fact of its own.
- **Why.** Today's red box already does what the plan's decision 1 asks (D1078: red, no card), so the user is warned
  and nothing is shown as theirs. W8 there would need a new fact computed and sent by the vault: more code on the
  money path for a sharper wording only.
- **Rejected.** Building the vault's "someone else's receiver" fact so W8 shows for this case (more vault code for a
  wording change; can be raised again later).
- Address impact: **none**.

Amends: D1080
