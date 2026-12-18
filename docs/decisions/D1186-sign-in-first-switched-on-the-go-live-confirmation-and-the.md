### D1186. Sign-in first switched on: the go-live confirmation and the review's three rule changes
- Date 2026-12-18 · Status: **confirmed by the Tech Lead 2026-12-18**; built on PR 588 (not merged, not deployed) ·
  Branch: `feat/signin-first-on`
- **Decision.**
  1. **Go-live confirmed.** The Tech Lead confirmed D1057's go-live step 3 on 2026-12-18, after step 1 (the Google
     spike's legs B, C and D re-run that day for a Gmail, a Workspace and an outside-address account, all passed:
     PR 582, `docs/context.md`) and step 2 (an independent security review of the built change, verdict safe to
     switch on). Step 4 is the switch-on branch: `SIGNIN_FIRST_FOR_RETURNING = true`.
  2. **Three rule changes beyond D1057's answer 3**, from that review, for the swapped order's silent email request
     and first leg:
     - **A one-day pause on any other answer to the silent email request.** An answer that isn't an access token and
       isn't Google needing the user (`server_error`, `temporarily_unavailable`, `invalid_request`, any other error,
       a malformed answer, an ID token where an access token was asked) is relayed as it is and turns the marker into
       a one-day "not before" (`PAUSE_MS`; a longer one already in force is kept). Before, it left the marker alone.
     - **Google's own `access_denied` there is treated like `SILENT_ERRORS`:** the 30-day "not before", and slot 1
       says "not given" with no screen.
     - **`token_has_pii` on the swapped order's first leg clears the marker** (the 30-day "not before"), so the
       browser's next sign-ins are token_first's.
  3. **Accepted: one bit, "signed in recently on the shared client".** After a sign-in, a partner can tell from its
     shape (the two Google trips and their timing) that this browser signed in to some app on the shared Google
     client in the last 30 days; for a `pk_test_` app the `timings` lack `firstLoad` and `firstPrep`. It reveals no
     identity, no address and not which app (`security.md` "The email scope: two orders").
- **Why.** A lasting Google error on the silent request (or Google's own refusal) left the marker, so every sign-in on
  that browser paid the wasted trip again, and a Google identity with no wallet got `email_match_unavailable` on every
  retry. One day, not an hour: a transient Google error is over well before then and today's order costs only its
  ~1.2 s on that browser until then, while a lasting one repeats at most once a day per browser and a wallet-less
  identity signs in on its next try. `access_denied` from Google is a refusal like the silent errors, so it gets their
  rule. `token_has_pii` means Google's answer to this order can't be used on this browser: today's order is the safe
  one. The one bit is the cost of choosing the order per browser, and the review rated it low.
- **Rejected.** An hour's pause (a lasting error would come back many times a day, each time failing a wallet-less
  identity's sign-in). Thirty days for every error (one transient Google error would cost a month of the faster
  order). Leaving the marker on other errors (D1057 as built; the review's L1). Hiding the order's shape from the page
  (it would mean delaying the window or the token on purpose, undoing the saving).
- Address impact: **none**.

Amends: D1057
