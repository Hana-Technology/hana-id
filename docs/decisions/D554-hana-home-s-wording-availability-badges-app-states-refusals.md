### D554. Hana Home's wording: availability badges, app states, refusals
- Date 2026-11-10 · Status: built on `feat/hana-home-h7`; **confirmed by the user 2026-11-10** · Built: `home-page.ts` (`COVERAGE_TEXT`, `homeProblem`)
- Decision:
  - Availability, from the API's coverage: `shared`, `hana_client`, `exit` and `email` read "Available" ("Hana can open this wallet for you, even if the app stops running."); `partner_client` "May stop working" (it works only while the app keeps its own Google sign-in); `none` "Not available" (with "If the app still runs, use the app itself."); `unknown` "Not checked yet", checked once when the app's page is opened or on "Check now" (a user's own app by `?scopeId=`, another by `?appId=`, D502).
  - App states: `suspended` "Paused", `deleted` "Closed", a test app "Test app". Sections: "Your apps", "Find an app", "Other apps that use Hana".
  - Refusals read as fixed sentences picked by the API's code, never the API's own message, with the code and the request ID beneath: `home_no_wallet` "There is no wallet for this sign-in in that app." (D544); `home_busy` "Hana Home has reached its limit for today. Try again tomorrow."; `rate_limited` and any other 429 "Too many requests. Wait a minute and try again."; every 5xx and a network failure "Hana Home is not reachable right now. Nothing on screen was lost. Try again in a moment."; every 401 ends the sign-in (D553).
- Why: plain words, no internal terms (scope, coverage, derive); one place to change them.
- Amended 2026-11-10 (H7's security review, D559): the availability words changed. "Available… Hana can open this wallet for you" showed on apps where the user has no wallet, and promised an action the page doesn't offer yet.
- Address impact: none.

