### D255. When google-match can't answer, a Google identity without a wallet or an account is refused
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); amended by D264 (declined consent and another account get their own screen and
  reasons); built (`vault/login.ts` `matchGoogle`) · Source: spec "The four cases" ("The
  vault runs google-match before any chain call"), D122
- Decision: in a login of an app with email, if the issuer is unreachable, answers an error, or no access token came
  (the user declined Google's email consent), the vault reads `get_identity` / `get_account` of the Google identity:
  own, never opened and not the root of an account with members → refused (`api_unavailable`, `data.reason:
  'email_match_unavailable'`, "try again"); otherwise (it has a wallet, or is in an account) a plain login.
- Why: such an identity may be case A (an email wallet exists for its address); a plain login would derive its own
  path, a second wallet that can never merge (D122). An identity that already has a wallet can't be case A.
- Cost: while the issuer is down, nobody can open a *new* Google wallet in an app with email; existing users are
  unaffected. A user who refuses Google's email consent can't open a new Google wallet there.
- Rejected: proceeding without the match (a second wallet); refusing every Google login (existing users locked out).


Superseded by: batch 8b review: Declined or another account: the popup's consent screen, `email_consent_declined` / `google_account_mismatch` (D264) (was: D255: no access token (declined) → `email_match_unavailable`)
