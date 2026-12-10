### D195. Case A, not Google-hosted: google-match prepares the code challenge, the popup sends it with `resend`
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (built on `feat/email-login-4`, not merged) · Source: build of
  `docs/email-login-spec.md` "Endpoints" (`link` "from the user's Link and continue"), "How the popup gets Google's
  verified email" (the access token is revoked after the call) and "The four cases" ("a code to a…@domain first
  (purpose `auto_link`)")
- Decision: when google-match finds case A and the address isn't Google-hosted, it creates an `auto_link` challenge
  itself, holding Google's verified address, the Google `sub` and sha256 of this login's session nonce preimage, and
  sends nothing; it answers `challenge: {challengeId, expiresAtMs, to: "a…@domain"}` (no `challenge` for a suppressed
  mailbox or one the limits refuse, D198: the popup then offers only "Sign in with email"). After the user's "Link and
  continue" the popup calls `POST /v1/email/resend {challengeId}`, which sends that challenge's first code (it counts
  as a code, not as one of the two resends). `verify` then re-reads the chain (D133) and mints the `auto_link` token
  only if the case is still A and linkable (`409 link_refused {decision}` otherwise). `start` refuses purpose
  `auto_link`. `link` gates only the minting of `emailToken` (Google-hosted case A; case B with a `linkTicket`), so
  the vault sends `link: true` on its own at a Google login, as the spec says for Google-hosted case A.
- Why: the spec's two-step reading ("call again with `link: true` after the click") can't work, since the access
  token is revoked at the end of the first call, and a `start` with purpose `auto_link` would need the popup to hold
  or retype the address Google reported, letting the caller choose which address gets the code. Here only Google's
  verified address can receive it, and nothing is mailed before the user's click.
- Cost: the address sits in the challenge object for up to 10 minutes even when the user picks "Sign in with
  email" (the privacy table's "challenge object until it ends (≤ 10 min)").
- Rejected: not revoking the access token until the second call; letting `start` take `auto_link` with a typed
  address.


Superseded by: batch 8b review: Never revoked: revocation ends the whole grant, so the consent came back every login (D265) (was: google-match revokes Google's access token (D195, D254; the interactive email consent "the first time only"))
