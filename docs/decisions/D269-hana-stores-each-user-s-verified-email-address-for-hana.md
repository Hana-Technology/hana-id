### D269. Hana stores each user's verified email address, for Hana staff only; partners don't see it
- Date 2026-11-04 · Status: confirmed by the user (2026-11-04: 'let's make the change and store the emails, as admin
  we want to be able to see the emails, no need to worry about privacy obligations … by default, partners cannot see
  the user's emails unless the user explicity approves … hide the user's emails for now') · Built: the table and its
  writer on `feat/user-emails-foundation` (`apps/email-issuer/migrations/0002_user_emails.sql`,
  `apps/email-issuer/src/directory.ts`); on `feat/user-emails`: the email write at every 200 of `verify`
  (`handlers.ts` `handleVerify`: session, case B, the link purposes and auto_link), `admin user:list` / `user:find`
  (`scripts/lib/admin-users.ts`, the issuer's D1 through wrangler with its log file off) and the screen text (D264's
  note); on `feat/google-token-first`: the Google writes, google-match's after its checks pass (whatever the
  decision) and google-record's (D270's token_first, an app without email login), both userinfo's address with
  `email_verified` and `hosted` (`handlers.ts` `checkGoogleSignIn`, `recordGoogleSignIn`, `handleGoogleRecord`).
  Migration 0002 not yet applied on sandbox-dev · Amends D119 and D230 ("the address is never kept"), D264's screen
  text ("it isn't kept"), the spec's "Privacy and what is stored"
- Decision: the email issuer, the only part that ever sees an address, keeps a user directory in its own D1:
  `user_emails` (provider, sub as on chain, the verified address, `email_verified`, `hosted`, first and last seen)
  and `user_email_apps` (which apps and scopes each identity logged in to). Email logins write at a successful verify
  (the normalized address); Google logins at google-match, and under D270 at every Google login whose app is on an
  issuer env. Writes are best effort after the answer (`waitUntil`): a failed write logs `directory_write_failed`
  (app and scope only) and never fails or slows a login. Hana staff read it with the admin CLI now, the admin
  console's Users page later (batch C). Partners don't: the API, the SDK and the partner console read nothing from
  the issuer's D1 (the batch C spec already shows partners "no email or Google account"). A user-approved share to a
  partner is later work (UX not designed). Logs still never carry an address.
- Why: staff need to find a user's wallet by address (support) and see who uses which app, as Privy's dashboard
  does; a stored `sub` per address also keeps existing email users' wallets reachable if `K_sub` were lost.
- Cost, accepted by the user: a table joining each address to a public wallet, so a reader of the issuer's D1 learns
  each user's on-chain balance and history; the privacy obligations that come with it are out of scope for now.
- Caveat (as Privy): an app on its own Google client (D42) can read its users' addresses through Google regardless.
- Accepted (security review, 2026-11-04): anyone can make google-record, or google-match, write directory rows for
  their **own** Google account and any active app, including apps that account never logged in to: the endpoints
  check the Google tokens and the session commitment, not that a session was opened, and `Origin` can be forged
  server to server. Harmless to matching and linking, which read `email_hints` and never the directory; it affects
  only the accuracy of the staff view (an app listed for a Google identity is a strong hint, not proof).
- Accepted: under D270's token_first the popup on Hana's auth origin parses Google's tokeninfo answer, which includes
  the address, in memory and keeps only `sub` (with `aud`, `azp` and `expires_in` checked). Nothing of it is relayed,
  stored or logged.
- Review fixes (branch `fix/user-emails-review`, 2026-11-04; the REST read and the `wrong_client` exception to
  confirm):
  - Writes land out of order (`waitUntil`): an upsert updates `email`, `email_verified`, `hosted` (and an app row's
    `scope_id`) only when its `last_seen_ms` ≥ the row's; `first_seen_ms` is the MIN, `last_seen_ms` the MAX
    (`directory.ts`).
  - A Google row with `email_verified = 0` is that account's claim to the address, possibly someone else's address:
    `user:find --email` lists such rows apart under "UNVERIFIED: this Google account claims the address but Google
    hasn't verified it; don't treat it as the owner", `user:list` tags them, `--json` has `unverifiedClaim`
    (`admin-users.ts`).
  - The CLI's statement (which can hold the searched address) never goes in a process argument (`d1.ts`
    `issuerD1Execute`): locally a 0600 file in `.secrets/tmp/` (0700) passed as `wrangler d1 execute --file`, deleted
    in a `finally` (a killed run's file is swept after 15 min); remotely D1's REST query endpoint with the operator's
    wrangler credentials (`wrangler auth token --json`, read over a pipe), because wrangler 4.151.1's `--remote
    --file` is D1's import: the file goes to Cloudflare's import bucket, the database is unavailable while it runs,
    and only counts come back, never rows. Rejected: keeping `--command` for the remote read (the address in `ps`
    and in endpoint-monitoring logs of the operator's machine); fetching every row and filtering locally (doesn't
    scale).
  - google-record is called only after `/v1/login` succeeds and the key passes its check, in the background, never
    awaited, so a refused or cancelled login isn't recorded as a login to the app (`vault/login.ts`). google-match
    stays before the login (matching needs it).
  - A record-only login (token_first, no email login) no longer depends on tokeninfo: when tokeninfo gives no
    answer or refuses the token, the popup drops the access token, writes nothing to slot 1 and makes batch B's
    openid request (account chooser, the login's nonce); its ID token is relayed without `access: 'follow'`, so the
    vault records nothing and the login goes on (`callback-page.ts` `recordOnlyFallback`). Another client's token
    (`wrong_client`) still ends it: that is tampering, not an outage. Apps with email login stay fail-closed (D255).
- Rejected: encrypting the column (exact-match search only; staff want Privy-like search); showing partners the
  address by default.


Amends: D25, D96, D119, D230, D264
