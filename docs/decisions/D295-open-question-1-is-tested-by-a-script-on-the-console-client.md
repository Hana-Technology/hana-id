### D295. Open question 1 is tested by a script on the console client's real redirect URI; `at_hash` is the expected finding
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09, after reading the review's note; **the spike is not run** (the user runs it after setup
  step 11) · Built on `feat/batch-c-9` (`scripts/console-code-flow-spike.ts`, `scripts/lib/console-code-flow.ts`)
- Decision: `corepack pnpm --filter @hana-id/scripts console-code-flow-spike <env>` runs the code flow with the console
  client for `scope=openid` and `scope=openid email`, on its only redirect URI (no extra one is registered): the
  operator pastes the callback address from the browser (hidden input; the deployed callback, if any, exchanges
  nothing for a state it doesn't know), the script exchanges the code with the secret from
  `.secrets/<env>/console-google-client.json` and its own PKCE verifier, verifies the token and prints claim names and
  verdicts only (`docs/operations.md` "Console code-flow spike (open question 1)").
- Expected finding, to decide before C10: Google's docs say an ID token issued with an access token in the server flow
  always carries `at_hash`. Then the `openid` leg reports "NO EMAIL, BUT at_hash": no personal claim, but the API's
  allow-list refuses `at_hash`, so every step-up and owner-action token from the code flow would be `token_has_pii`.
  Options then: add `at_hash` to `TOKEN_CLAIM_ALLOW_LIST` everywhere (core, the API, the console: it is a truncated hash
  of a short-lived access token, not personal data; recommended), or allow it only on the console audiences' paths.
  Not changed now: D271's list moves only with the user's word and the spike's answer. **Decided: D342** (the first
  option, confirmed 2026-11-04 before the spike runs).
- Rejected: a loopback redirect URI on the console client for the test (the client must keep exactly one redirect
  URI); a browser page like `spike-email.html` (the code exchange needs the client secret).

