### D199. HTTP, data and chain readings of the issuer
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09, after reading the review's note (built) · Source: build of the spec's "Endpoints", "The four cases",
  "Privacy and what is stored", "Deliverability" and "Issuer configuration"
- Decision:
  - CORS per route: `start`, `resend`, `verify` for `authOrigin`; `google-match` for `vaultOrigin` (the spec says
    "authOrigin only" but also that the vault sends google-match); a browser route without that exact `Origin` is
    403, and needs `Content-Type: application/json`. JWKS and discovery are `GET` with `*`. Every response `no-store`.
  - The issuer reads the API's D1 read only (binding `APP_DB`: `apps`, `plans`); `apps.login_methods` is expected
    comma-separated (`'google'`, `'google,email'`), and until the API's batch 6 migration adds it, email is off for
    every app. `email_hints` (issuer D1) holds `(scope_id, email_sub, google_sub, updated_at_ms)`, written at every
    google-match with a Google-verified address; `verify` (purpose `session`) reads at most 4 hints and answers
    `googleWallet: true` when a hinted Google identity has the wallet in case B, with a `linkTicket` only when the
    contract would accept the join. Tickets live in the `EmailChallenge` namespace (`t:` + sha256 of the ticket),
    single use for any google-match that presents them.
  - Before minting any link token (`auto_link`, `link_new`, `link_account`, `link_change`) the issuer reads
    `get_config().unrecorded_wallets` fresh: while it is true (D135) google-match answers `linkable: false` and
    `verify` `409 links_unavailable`.
  - google-match answers `{decision, googleHosted, linkable, emailToken?, linkImmediate?, challenge?}`; `decision` is
    `none`, `linked`, `pending`, `both_wallets`, `unlinked`, `case_a` or `case_b`, judged exactly as the contract's
    `auto_link` (`linkable` false when the account is full, already has the joiner's provider, or the joiner is
    linked elsewhere: the popup then offers only "Sign in with {the other method}").
  - Client proofs: `sub` = `hana-client-proof` (never an `e1.` sub); Access and the staff allowlist come from
    `emailIssuer.access` (its own Access application on that path, D88's second check); every proof is a row in
    `email_admin_audit` and `email_issuance`.
  - Suppressions are fed by SendGrid's **signed** Event Webhook (`POST /v1/email/webhooks/sendgrid`, ECDSA P-256 over
    timestamp ‖ body, ≤ 10 min old): hard bounces and spam reports, stored as `email_key` = HMAC(K_rl, the exact
    normalized address, `+tag` included), the spec's definition. Not the mailbox key: on a domain where `+` isn't
    sub-addressing, `victim+x@domain` is someone else's mailbox, and making it bounce must not suppress `victim@domain`.
  - A chain or Google outage after a correct code (verify of `session` reading hints, or `auto_link`) answers 502 and
    the code is spent: the user starts again (never a guessed `googleWallet: false`, which could make a second wallet).
- Why: each closes a gap the spec left, on the side that keeps a matched person to one wallet and addresses off logs
  and storage.
- Open for batch 6: how `{apiUrl}/v1/email/*` reaches this Worker. On sandbox-dev (`*.workers.dev`) the API Worker
  would forward it through a service binding, so request bodies (addresses and codes) would pass through the API
  Worker's memory; a route on a Hana zone in production avoids that. Decided by D230 (batch 6): the issuer's own
  workers.dev URL on sandbox-dev (`emailIssuer.url`), a zone route in production; never through the API.
- **Amended after the independent reviews (2026-11-02; to confirm):**
  - **Staff routes (M2):** every `admin/*` route needs `Content-Type: application/json` and refuses any `Origin`
    header (no cross-site simple request can reach them), takes a support reference `ticket` (1–64 characters) kept in
    the audit row, and writes the audit row **before** acting. Unlocks and unsuppressions are capped per mailbox at 1 a
    day and 3 in any 30 days. The Access application's session cookie is to be set to SameSite=Strict (operations).
  - **Client proofs (tokens review L6):** minted only for a scope `get_scope` returns now (no cache), with
    `actionNonce` equal to its current `action_nonce` and at least one active app with email on.
  - **Suppressions (M3):** `admin/unsuppress {email, ticket}` (capped and audited like unlock; SendGrid's own list is
    cleaned by hand, runbook). The webhook counts only events of the issuer's own categories (`hana-id-code`,
    `hana-id-link_notice`). A bounce lapses after 30 days; a complaint lasts until a staff unsuppress. Suppressions are
    keyed by K_sup = HMAC(K_sub, "hana-id/suppression-key/v1"), so rotating K_rl or K_code never drops them (K_sub is
    never rotated). `email_complaint_rate` is logged when the complaints of 24 h pass 5 (M4).
  - **Webhook (L5):** the timestamp and signature shape are checked before the body is read, the verification key is
    imported once per isolate, and the route is limited per IP (120 per 10 min).
  - **Access (L6):** a failed certs fetch or an unknown kid is negatively cached for 30 s.
  - **Per-purpose mail (tokens review M1):** each purpose has its own subject and wording (`session`: sign in;
    `link_new`: add this email; `link_account`: allow another sign-in method to open the wallet this email opens in X;
    `link_change`: remove or cancel a sign-in method; `auto_link`: link your Google sign-in to the wallet this email
    opens). The spec's "Phishing" wording ("add this email to an existing wallet" for every link purpose) was wrong for
    `link_account`, `link_change` and `auto_link`; the spec is history and is not edited.
  - **Case B on the server (tokens review L1):** when `verify` finds that a hinted Google identity has the wallet
    (case B), it returns no `idToken` (`{googleWallet: true, linkTicket?, deviceTicket}`), so an email login can't open a
    second wallet even if the popup misbehaves. Hints are written for every Google-verified address (D119, as the user
    decided): a Google-hosted case B links at once, any other only after 24 h (mode 0), with a link notice to the
    address. (A first version of this fix wrote hints only for Google-hosted addresses; it was reverted because it
    overrode D119.)
  - **Residual risk, to confirm (tokens review L1, scan of the D119 revert):** for a non-Google-hosted address, Google's
    word that an account has the address says nothing about who reads the mailbox today. A stale Google account G still
    holding an old address (a former employee's, a recycled domain's) can steer the address's new owner E, at E's email
    login, to G's wallet in a scope: E gets no session of its own there (case B withholds `idToken`) and is offered the
    link. Bounds:
    - **180 days:** a non-hosted hint counts only while G logged in with that address within the last 180 days
      (`email_hints.updated_at_ms`, renewed at every such Google login); older non-hosted hints are ignored and pruned
      (the address's own at each `verify`, up to 50 others at each hint write). Hosted hints don't lapse.
    - **24 h and notices:** a non-hosted case B joins only after 24 h (mode 0), and the address gets a link notice.
    - **A cancel frees E:** while the join is pending, a cancel by G's wallet or by E itself (`cancel_link` with a
      `link_change` "cancel" code) removes it, and E's next email login gets its own wallet.
  - **The alternative, for the user to choose (proposed by the scan):** for a non-hosted address, give E its own
    session in case B and make the link an option the popup offers, at the cost of D122's "no second wallet" for those
    addresses (a person whose old Google account really has the address would then hold two wallets in that scope until
    they link). The code does the stricter D119/D122 reading with the 180-day bound.
  - **Link tickets (tokens review L2):** a `linkTicket` is bound to the app, the address's `sub` **and** the hinted Google
    identities found in case B; google-match accepts it only for one of those (binding the relayId is left for batch 8).
  - **Retention (independent review L3):** SendGrid's Email Activity keeps each message's recipient and events (3 days,
    longer only with the paid Email Activity History add-on, per SendGrid's docs at the time of writing; check at setup)
    and Hana can't shorten it: "the minimum the plan allows" means not buying the add-on. The issuer's own logs and
    storage hold no address. `email_issuance` pruning (24 months, D90) is a batch C13 follow-up. **Corrected (abuse
    re-check):** SendGrid's suppression lists (bounces, blocks, spam reports) keep the address **until it is removed**,
    whatever the Email Activity retention; the runbook's unsuppress step removes it there.
  - **Amended after the abuse re-check (2026-11-02; to confirm):**
    - **Staff mail to the address (M3):** `admin/unlock` mails the unlock link; `admin/unsuppress` mails a one-time
      confirmation (`{authOrigin}/email/confirm#uc1.…`, 24 h) and the suppression is removed only by
      `POST /v1/email/confirm {token}` from `authOrigin` (IP-limited like `resend`), so only the mailbox's holder can
      undo a suppression. Both mails are categories `hana-id-unlock` and `hana-id-confirm` (the webhook counts them),
      from the owner pool. Staff see `{mailed}` and never a token. `admin/revoke-tickets` is new (D198).
    - **The spec's "Phishing" line (spec line 319: "the link purposes use different wording ('add this email to an
      existing wallet')")** is superseded by the per-purpose texts above; the spec is history and stays as written.
    - **Access negative cache (L3):** a failed certs fetch or an unknown kid is cached for 30 s, so a burst of forged
      kids can't make the Worker refetch the certs; a real key rotation is picked up at most 30 s late.
    - **Webhook limit (L4):** 120 posts per 10 min per IP is a guess at SendGrid's batching; watch `limit` lines for
      `ip:webhook:10m` on sandbox-dev and raise it if SendGrid's real traffic reaches it (a refused post is retried by
      SendGrid).

