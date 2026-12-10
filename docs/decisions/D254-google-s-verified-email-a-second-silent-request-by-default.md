### D254. Google's verified email: a second, silent request by default; one interactive retry; the switch waits for the spike
- Date 2026-11-03 · Status: retired by the user 2026-11-09 (replaced: Replaced as the live flow by token_first, with email on Google's own screen (D270); the second request is only the tested fallback, and one_request is removed (D273)); amended by D264 (an explainer before the retry), D265 (the token is never
  revoked, so the retry is the first login's only), D270 (a third flow, `'token_first'`, in force since 2026-11-04,
  when the spike passed: `'second_request'` is now the tested fallback) and D273 (`'one_request'` removed; the
  callback's claim allow-list); built (`packages/web/src/auth/google.ts` `GOOGLE_EMAIL_FLOW`, `callback-page.ts`) ·
  Source: spec "How the popup gets Google's verified email" (the spike decides; the fallback), build plan batch 0
- Decision: `GOOGLE_EMAIL_FLOW = 'second_request'`, a code constant (changed only by a reviewed change). In a login of
  an app with email the login's own request stays `response_type=id_token`, `scope=openid`; the callback relays the
  token with `access: 'follow'`, then requests `response_type=token`, `scope=email`, `prompt=none`,
  `login_hint=<the token's sub>` and relays the access token in follow-up slot 1. When Google answers that silent
  request with `consent_required`, `interaction_required`, `login_required` or `account_selection_required` (the first
  time an app's client asks for `email`), the callback asks once more without `prompt=none` (Google shows its email
  consent); a second failure is relayed as the error. `'one_request'` (`id_token token`, `openid email`) is built but
  off, for after the spike (`apps/smoke/spike-email.html`). A link task's and a proof's Google requests never ask for
  `email`. Either way the vault and the API keep refusing an ID token with `email` (`token_has_pii`).
- Why: the fallback is correct whatever the spike finds; the spec's `prompt=none` alone would fail the first login
  of every user (no consent yet), and turning that into "no match" would refuse their login (D255).
- Rejected: `prompt=consent` on the retry (asks every time); one request now (unknown whether the ID token carries
  `email`).


Superseded by: batch 8b review: Never revoked: revocation ends the whole grant, so the consent came back every login (D265) (was: google-match revokes Google's access token (D195, D254; the interactive email consent "the first time only"))
Superseded by: `packages/web/src/auth/google.ts`: `'token_first'` (in force since the spike passed on 2026-11-04, D270) or `'second_request'` (the tested fallback); `'one_request'` removed (D273) (was: D254: `GOOGLE_EMAIL_FLOW` `'second_request'` or `'one_request'` (`id_token token`, `openid email`))
