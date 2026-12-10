### D391. The admin Users screen: three POST routes, the wallet directory and the chain joined by provider and sub
- Date 2026-11-05 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/users.ts`, `routes.ts`,
  `near.ts` (`getIdentity`, `getAccount` with the block height), `public/app.js`; `apps/api/src/rpc/admin.ts`
  `appNames`, `directory/read.ts` `adminAppNames`; console-core `adminAppNamesInput` · Source: spec "Users screen",
  D275, D310 ("admins see email and wallets"), D346
- Decision:
  - `POST /api/users/search` (the issuer's `search`, ticket optional), `POST /api/users/get` (ticket required: refused
    at the BFF before any call, then by the issuer), and an addition, `POST /api/users/find`: a wallet address, User ID
    (`u1_…`), internal id (`hu_…`) or Support ID goes to `AdminRpc.findUsers` (the wallet directory; no address, no
    issuer call); the SPA sends those forms of the search box there. The lookup with a user's activity is C15's
    `POST /api/support/lookup` (D394–D396, its own audit in the console's `audit_log`); its screen isn't built yet.
  - **The detail** joins, by provider and sub: the issuer's row and apps; `AdminRpc.findUsers({query: sub, provider})`
    (every wallet-directory user holding the identity, per scope: User ID, Support ID, internal id, identities,
    wallets); the apps' names, orgs and environments in one call of a new read, **`AdminRpc.appNames({appIds ≤ 50})`**
    (deleted apps included; `getApp` needs the org, which the directory doesn't know); and per scope (the directory's
    apps' and the wallet users', at most 8) `get_identity` and, when it is in an account, `get_account`, with the block
    height. The path is `{scope}#{provider}#{sub}#0` for `own` and the root's for `member` and `pending` (from
    `effective_at_ms`); a failed read is `chain_unavailable` with no path; members are listed by key with the sub where
    the wallet directory knows it. A directory miss still shows the wallet directory and the chain.
  - **The SPA** keeps the search and the last ticket in memory only (no URL, no storage), opens nothing by itself,
    shows the CLI's warning text (console-core `UNVERIFIED_CLAIM_WARNING`, now also the CLI's) on unverified rows and
    details, and has no export or select-all. Labels follow the partner Users screen ("User ID", "Support ID",
    "Google"/"Email", "Stellar"/"EVM").
  - **The audit view** adds the issuer's rows (`auditSince`, newest first, by staff and action) as a third source of
    `GET /api/audit` (`directory`, with `{error}` in its place when the issuer fails, so the page stays up). The CSV
    keeps the console's rows only.
- Why: the wallet directory is the API's (D310), so the join happens in the admin Worker, the only place that may hold
  both; one `appNames` read instead of a `getApp` per app keeps the page inside its call budget.
- Rejected: `AdminRpc.listScopes` to find each app's org (a walk of every scope); listing directory emails beside a
  `find` answer (each would be a directory read with its own audit row and budget: staff open the identity instead).
- Amended 2026-11-05 by D410: a search by `sub` or by a full address needs the ticket (browsing doesn't);
  `POST /api/users/find` needs one too and is audited first in the console (`users.find`); the SPA opens a user at the
  fixed path `/users/open` from memory (the history entry an opaque number), never `/users/<provider>/<sub>`.


Superseded by: security review 2026-11-05: A search by `sub` or a full address needs the ticket; `find` ticketed and audited first (`users.find`); the detail at `/users/open` from memory (D410) (was: D392: the directory search's ticket optional on every search; D391: `POST /api/users/find` unticketed, unaudited; the SPA's detail at `/users/<provider>/<sub>`)
