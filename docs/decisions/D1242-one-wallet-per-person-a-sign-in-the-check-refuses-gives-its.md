### D1242. One wallet per person: a sign-in the check refuses gives its place in the app's quota back
- Date 2026-12-23 · Status: **built on `fix/one-wallet-server-findings`, not deployed** · Branch: `fix/one-wallet-server-findings`
- **Decision.** After the server review of one wallet per person.
  1. **A refused sign-in costs none of the app's quota.** At `POST /v1/login` the check and the quota still run side by side, so
     nobody waits longer. If only the check says no, the place is given back before the answer, in every state of the switch,
     also when the caller has gone. The per-IP limit keeps its count. This replaces D1231's "a check that said no still costs one of
     the app's quota". `POST /v1/link` did so already (D1234).
  2. **Report also counts whom `on` would turn away for want of an answer.** D1230 let report judge from the marks alone. It
     still does, but beside each sign-in the email service now tries what `on` would read on NEAR, in the same time limit. Nobody waits for it and
     nothing is written; a failure is counted `would:unavailable` instead of the attempt's other reason.
- **Why.** A refused sign-in relays nothing, so its token stays good for an hour and could be sent again and again. That filled the
  app's minute and day, and everybody in the app got "rate limited", with the switch off too. And without the second count,
  nobody would know before `on` how often NEAR or the email service is too slow.
- **Rejected.** Counting the quota after the check: no place is ever held in vain, but every new person waits one more round trip.
  Remembering refused tokens: another store to keep, for the same result. Waiting for NEAR in report: it would slow sign-ins down to
  measure them.
- **Limit accepted.** A refused sign-in holds a place while it is being checked (2 s at most). Copies of one request wait for each other in a server,
  so filling an app's minute that way takes many different fresh sign-ins at once, from many IP addresses, again and again.
- Address impact: **none**.

Amends: D1230, D1231
