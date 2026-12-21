### D1196. Release and showing to Sodax: what ships and what stays off
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21)** · Branch: `fix/demo-not-signed-line`
- **Decision.** The Tech Lead's answers of 2026-12-21:
  1. **Release.** All of `next` is released to `develop` once the queued PRs merge.
  2. **Reviewed Sodax calls stay off** for this showing. The signing round for them is a separate step.
  3. **Early addresses for Sodax's own app.** The partner terms clause for early addresses is approved in principle, and
     early addresses get switched on for Sodax's own app. The exact clause text goes to the Tech Lead for sign-off
     first, and nothing is switched on until then. Sodax's org and app aren't created on sandbox-dev yet.
  4. **Checks.** The preview browser check and the two Safari checks happen now, on today's deploy. The timed sign-ins
     happen after the next deploy.
  5. **Stay unlocked.** The Sodax demo app's stay-unlocked time goes to 7 days, in the session after the deploy.
  6. **The demo app's line** for a signing `4001` with no known `data.reason` (none, or one the page doesn't know)
     becomes exactly "Not signed. Try again.", matching the SDK. The three known reasons, `rejected`, `window_closed`
     and `timed_out`, keep "Not signed: rejected or window closed." (`apps/demo/src/errors.ts`).
- **Why.** One release of everything queued keeps `develop` and the deploy in step. Reviewed calls and early addresses
  each need a sign-off (the signing round, the clause text) that hasn't happened, so they stay off for the showing.
  The browser checks need only today's deploy; the timed sign-ins measure the next one. The demo's old line claimed a
  Reject or a closed window even when no reason came, and the SDK already says "Not signed. Try again." there.
- **Rejected.** Switching early addresses on before the clause text is signed off. Signing the reviewed Sodax calls
  for this showing. Changing the demo's line for the three known reasons (the decision covers the no-reason case
  only).
- Address impact: **none**.

Amends: D1156
