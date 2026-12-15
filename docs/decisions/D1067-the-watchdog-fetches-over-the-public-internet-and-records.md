### D1067. The watchdog fetches over the public internet and records why a fetch of Hana's documents failed
- Date 2026-12-15 · Status: **in force** (built on the branch; asked for by the Tech Lead 2026-12-15 after the
  sandbox-dev alerts; needs a watchdog redeploy on sandbox-dev, by a person) · Branch: `fix/watchdog-public-fetch` ·
  Amends D210 (the `:sustained` page's details) and D190 (the email JWKS fetch warning's details)
- **Decision.**
  1. `watchdog gen` sets the compatibility flag `global_fetch_strictly_public` (beside `nodejs_compat`) on **every**
     env's watchdog, not only those with `watchdog.cloudflare.sameAccountAsApi`. Every fetch the watchdog makes goes
     through Cloudflare's public front door, as the admin Worker's have since 2026-11-06 (commit `13f3a28c`).
  2. A failed fetch of Hana's identity documents or email JWKS keeps its reason. `fetchFailure` (`apps/watchdog/src/http.ts`)
     maps it to a fixed code: `http_<status>`; `http_<status>:cf_<digits>` when the body is exactly Cloudflare's
     `error code: <3-5 digits>` page (read from a body of at most 64 bytes; only the digits are kept); `timeout`;
     `too_large`; `not_json`; `type_error` (a TypeError: fetch's DNS, connection and TLS failures are TypeErrors, and so
     is a bug, so the name claims no more); else `error`. For `type_error` and `error` it also keeps the
     error's name and message, escaped to printable ASCII and cut at 120 characters. The code goes into the title and
     `details.last_error` of `identity_jwks_unreadable:<document>:sustained` and `email_jwks_mismatch:fetch` (the
     message as `details.last_error_message`), into the check's note, and into one `identity_fetch` /
     `email_jwks_fetch` log line (`code` only). The alert's title and details hold the reason of the failure that raised
     it and keep it while it stays open (an open condition isn't rewritten); the note and the log say each run's.
     Never a body or a header value. Alert keys, severities and the 3-runs
     rule are unchanged.
- **Why.** From 2026-12-14 about 22:35 UTC sandbox-dev's watchdog paged both identity documents and the email JWKS as
  unfetchable while `curl` from outside got 200. All three URLs are `workers.dev` Workers on the watchdog's own account
  (D125); the likely cause is Cloudflare's error 1042 (a Worker fetching another Worker of the same account without the
  flag), the exact failure the admin Worker had on 2026-11-06. It was not proven because the watchdog dropped the
  reason. The flag on every env: the watchdog's purpose (D210) is to see what partners see from the public internet;
  without the flag a same-account fetch either fails (1042) or, for a URL on a zone of the same account that a Worker
  route serves, goes to the zone's origin, skipping that Worker and the zone's security settings, which is not what
  partners get. On envs where the watchdog has
  its own account (D86) the flag changes nothing; every fetch is to a public service and none to the watchdog itself,
  so no loop. One config for every env is simpler to reason about. Keeping the reason makes the next failure explain
  itself from the alert alone.
- **Rejected.** A service binding from the watchdog to the API and email issuer: it reads the Worker directly, not the
  public URL, so a route, WAF or DNS change that hides a key from partners goes unseen, and it can't work across
  accounts (D86). The flag only on `sameAccountAsApi` envs: leaves the same-zone Worker-route case and two configs to
  reason about, for no gain. Storing the body or headers of a failed answer: an answer from a compromised account is
  hostile input and could carry anything; the status and Cloudflare's digits say enough.
- Address impact: **none**.

Amends: D190, D210
