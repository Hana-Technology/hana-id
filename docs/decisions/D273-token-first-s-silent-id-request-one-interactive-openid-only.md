### D273. token_first's silent ID request: one interactive openid-only retry; `'one_request'` removed; the callback refuses PII before relaying
- Date 2026-11-04 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (taken while building D270) · Built on `feat/google-token-first`
  (`packages/web/src/auth/callback-page.ts` `tokenFirstId`, `relayLeg`; `auth/google.ts`) · Source: D270, D254, D264
- Decision:
  - When token_first's silent `id_token` request (`prompt=none`, `login_hint`) fails with `login_required`,
    `interaction_required`, `consent_required` or `account_selection_required`, the callback asks once more without
    `prompt=none`: still `response_type=id_token`, `scope=openid`, the same `login_hint`, nonce and slot, with no Hana
    screen first. A second failure, or any other error, is relayed (`google_error`); an ID token whose `sub` isn't the
    access token's (tokeninfo's) ends the login with `google_account_mismatch`. (Amended by D341: the user cancelling
    this retry, `access_denied`, goes back to the login's choices instead of being relayed.)
  - `'one_request'` is removed from `GoogleEmailFlow` and the popup (it can't keep `email` out of the ID token, D270),
    so under every flow the only request whose ID token is relayed asks for `scope=openid` only. The vault still reads
    an access token beside an ID token (the relay format and the vault's tests use it); no popup sends one.
  - `/login/callback` checks every ID token it would relay (a login's, an ID leg's, a proof's, the export window's)
    against the claim allow-list first; one with any other claim is never relayed: the slot says `{error:
    'token_has_pii', claim}` (core `isRelayPayload` takes `claim` beside that error only), the window shows it and
    stays open, and the vault ends the login `token_has_pii` with `data.claim`, as its own refusal does (D270's
    "refused with nothing relayed"; `apps/e2e/tests/login.spec.ts` checks it in three browsers).
- Why the retry: the user has just signed in on Google's own screen in this window, so a silent failure is a Google
  session quirk (a Workspace re-auth policy, several signed-in accounts, cookies), not a refusal; one interactive
  openid-only request for the same account keeps that login alive without asking for anything new, so Hana's
  explainer (D264) has nothing to explain. More than one retry would loop on a real refusal; failing outright would
  end logins that a single confirmation saves. An unhinted request is never made: the account must stay the one whose
  email the access token carries.
- Not run in Playwright when built: the e2e bundles are built once per env with the flow compiled in, so a
  token_first run needed a third e2e env, the Google stub's token_first requests, and a browser route for tokeninfo
  with CORS; left for after the spike. Since the switch (2026-11-04, `feat/token-first-on`) the e2e bundles carry
  `'token_first'`, so no third env: the stub takes its requests (the chooser's access token, the silent ID request,
  this retry for an account whose silent answer is an error) and the tests' contexts route tokeninfo
  (`apps/e2e/tests/token-first.spec.ts`: the retry, tokeninfo unreadable, the directory rows, openid-only on chain);
  `'second_request'` keeps its unit and vault-harness tests only.
- Rejected: no retry (a Google quirk ends the login); Hana's explainer before the retry (nothing new is asked); keeping
  `'one_request'` behind the switch (a known-bad value one line away).


Amends: D254
Superseded by: `packages/web/src/auth/callback-page.ts`, `auth/email-page.ts`: The popup goes back to Hana's method chooser (or case B's choices) and the login goes on; closing it there is `login_cancelled`; `google_error` only for Google's real failures (D341) (was: D264, D270, D273: cancelling token_first's Google screen ends the login, `google_error` (`data.error: 'access_denied'`))
