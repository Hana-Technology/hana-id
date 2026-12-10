### D389. The directory search: exact or substring, verified rows first on an address search, the audit's `detail`
- Date 2026-11-05 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/email-issuer/src/directory-rpc.ts`
  (`search`, `get`, `termHash`), `test/directory-rpc.test.ts` · Source: spec "Users screen", D275, D269's review fixes
- Decision:
  - **Address term**: a full address (console-core `isFullAddress`) matches exactly, as typed and lowercased (Google
    rows) and normalized (`@hana-id/email`, email rows), the CLI's `user:find --email` candidates; anything else is a
    case-insensitive substring of at least 3 characters (`instr(lower(email), …)`, a scan), shorter is `bad_request`
    before any row is counted or audited. Filters: provider, app (`EXISTS` on `user_email_apps`), sub (exact),
    unverified only. No filter at all lists the newest identities.
  - **Order and pages**: newest first by `last_seen_ms`, ties by provider and sub; an address search first puts every
    Google account's unverified claim (`email_verified = 0`) after the verified rows (a claim is never first, so never
    a default target). The cursor is `<claim>:<lastSeenMs>:<provider>:<sub>` of the page's last row (no address);
    `next` comes with a full page. Default 50, at most 100.
  - **Audit `detail`**, built in the same D1 batch as the read: a search `{filters, q: {match: exact|substring, hash},
    page: first|next, rows, budgetCut?}`, where `rows` is counted in SQL from the same query and `hash` is 12
    characters of HMAC-SHA256(K_rl, label ‖ 0x00 ‖ value), b64url: label `mailbox` over the normalized address
    without its `+tag` for a full address (exactly an unlock's `subject`, so a search and an unlock of one address
    correlate in the audit), `directory-term` over the lowercased term for a substring. Without a usable `EMAIL_RL_KEY`
    an address search is refused (`internal`): it couldn't be recorded. A view `{provider, sub, found: 0|1}`: a miss is
    audited too. The ticket column is null on a search without one.
  - `get` lists the identity's apps newest first, at most 200 (`appsTruncated` past that).
- Why: the exact match is the indexed path support uses; the hash keeps "who looked for this address" answerable
  without storing it; counting in SQL keeps the audit and the read in one batch (the count can't come from the
  answer).
- Trade-offs: the claim-first order applies only to address searches (a list or filter walk keeps the `last_seen_ms`
  index order); a substring term's hash identifies the term only to someone holding K_rl.

