### D330. The watchdog's bearer stays in the admin Worker; its URL is the manifest's `watchdog.url`
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/watchdog.ts`,
  `scripts/gen-wrangler.ts`; `packages/env/src/schema.ts` (`watchdog.url`, `watchdogUrlProblem`) · Source:
  governance-spec "Status endpoint" ("a bearer token that only the admin Worker holds"), build plan C14
- Decision:
  - `WATCHDOG_STATUS_TOKEN` is an admin Worker secret, the same value as the watchdog's (from
    `.secrets/<env>/watchdog-secrets.json`, uploaded through stdin with `jq -e`). Only `src/watchdog.ts` reads it, into
    the `Authorization` header of its own calls; it is in no response, log line or error (a source test checks the
    readers and the uses).
  - The watchdog's origin is a new optional manifest field, `watchdog.url`: an https origin exactly (no credentials,
    port, path, query or trailing slash), and a workers.dev host must name `watchdog.cloudflare.workerName`. `gen`
    writes it as the `WATCHDOG_URL` var (with `NEAR_NETWORK` for explorer links); a production manifest's admin `gen`
    refuses without it. The Worker re-checks the origin at use and calls nothing when either is missing or malformed
    (`watchdog_unconfigured`).
  - Redirects are refused (`redirect: 'manual'`, a 3xx is `watchdog_bad_answer`): following one would send the bearer
    to whatever origin the answer named.
- Why: the token can read every alert and ack any of them, so it must not reach a browser; the manifest is where
  every other origin lives, and a typo'd host would otherwise receive the token.
- Rejected: a `--watchdog-url` flag on `gen` (an origin outside the manifest drifts); proxying the browser's request
  with the header added (the browser would choose the path).

