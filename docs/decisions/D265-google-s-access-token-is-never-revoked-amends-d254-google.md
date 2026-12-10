### D265. Google's access token is never revoked (amends D254); google-match is retried after 429 or 503
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/email-issuer/src/handlers.ts` `handleGoogleMatch`,
  `src/google.ts`; `vault/login.ts` `googleMatch`, `vault/issuer.ts` `MatchBusy`; `apps/smoke/spike-email.html` legs C
  and D) · Source: the batch 8b review (G-H1, G-H2, G-L1, G-L5, G-L6); amends D254, D195's "the access token is
  revoked after the call"
- Decision: google-match no longer revokes the access token. Google's revocation ends the user's whole grant to the
  client: the email consent would come back at every login (D254's interactive retry was meant for the first login
  only, which revocation made every login), on Hana's shared client it would also cancel the grant other apps of that
  client rely on, and two logins at once revoke each other's token. The token is email-scope only, expires within the
  hour, reaches the issuer once per login through a single-use relay slot, and is never stored or logged. Since it
  stays valid, the vault retries a `429` or `503` from google-match (its `retry-after` when it is at most 20 s, else 1,
  2, 4 … s; at most 45 s of waits, never later than 90 s before the login's own 5-minute limit), and gives up on a
  google-match that takes over 30 s.
- Gate: before 8b reaches real users, the user runs `apps/smoke/spike-email.html` legs C (a plain `openid` login after
  the grant: its ID token must carry no `email` or `email_verified`, or every later Google login of that user would be
  `token_has_pii`) and D (the silent request again: it must succeed without a prompt) on real Google. **Passed on
  2026-11-04** for a Gmail, a Workspace and an outside-address account (`tokenHasPiiLockout: false`; D silent with no
  prompt; `docs/context.md` "Google email scope spike").
- Rejected: revoking (the reasons above); revoking only on a mismatch (the grant is the user's, not the token's).


Amends: D195, D254
