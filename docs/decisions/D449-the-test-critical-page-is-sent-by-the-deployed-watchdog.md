### D449. The test critical page is sent by the deployed watchdog, behind its existing status token
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built: `apps/watchdog/src/test-page.ts`,
  `apps/watchdog/src/status.ts` (`GET`/`POST /test-page`), `scripts/lib/admin-test-page.ts` (`admin <env>
  watchdog:test-page [--yes]`); readiness 5.4 · Asked for by the user (readiness 5.4: a command that proves paging end to end)
- Context: the page must prove the path a real critical alert takes. The admin CLI is where such a command lives, but
  it can't send the page itself and prove that: the deployed Worker's secrets are not the local file (they can drift),
  and its network is not a laptop's (ntfy.sh rate-limited the Worker's shared IPs in the 2026-10-30 drill, HTTP 429s a
  laptop would never have seen).
- Decision: a new route on the watchdog. `GET /test-page` is the dry run (what the deployed Worker would use), `POST
  /test-page` sends one page on every critical channel with the same senders (`alerts.ts` `senderFor`, `sendSafe`). The
  command is `admin <env> watchdog:test-page`, a dry run without `--yes`, with the token from
  `.secrets/<env>/watchdog-secrets.json`. The route sits behind the existing bearer check (`WATCHDOG_STATUS_TOKEN`): an
  unauthenticated caller gets 401 and nothing happens; no token configured, 503.
- Why the existing token: its holders (the founders' secrets files and the admin Worker) can already acknowledge alerts,
  which is worse than ringing a phone with a page labelled TEST. A separate token would be one more secret to set and
  rotate for no gain. The admin Worker's client has no call to this route.
- Alternatives: (a) send from the operator's machine with the secrets file: no new route and no redeploy, but it proves
  neither the deployed secrets nor the Worker's network, the two things a drill most needs to catch. Not chosen.
  (b) a D1 flag the next cron run reads: no new cron needed, but no per-channel report back to the operator. (c) A real
  alert row through `deliverAlerts`: it would need acknowledging and re-send every 15 min (D450).
- Deploy: the watchdog redeployed once per env (no migration, new secret or var, no cron: 5 of 5 stay, D417); until then
  the command says the route is missing.

