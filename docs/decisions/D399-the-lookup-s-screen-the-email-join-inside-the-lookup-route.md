### D399. The lookup's screen: the email join inside the lookup route, audited by the issuer as `support_lookup`; one ticket rule for both audits
- Date 2026-11-05 · Status: decided while building (the `support_lookup` action was the requester's suggestion,
  "unless there's a reason not to"; the rest: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built on `feat/batch-c-15-screen`:
  `apps/admin/src/support.ts` (`lookupEmails`, `SUPPORT_EMAILS_MAX`, `SupportLookupAnswer`), `apps/admin/public/app.js`
  (`/support`, `openLookup`, the Users search and the wallet-directory block), console-core `directory.ts`
  (`DIRECTORY_GET_PURPOSES`, `directoryGetInput.purpose`) and `support.ts` (`supportTicket`),
  `apps/email-issuer/src/directory-rpc.ts` `get`; tests `apps/admin/test/support.test.ts`, `apps/admin/test-spa/
  support.test.ts`, `apps/admin/scripts/test/gen-wrangler.test.ts`, `apps/email-issuer/test/directory-rpc.test.ts`,
  `packages/console-core/test/{directory,support}.test.ts` · Source: build plan C15 "Screen: after C8b merges", D275,
  D388–D392, D394–D396 · Number: the next free one on `develop` when written (D398 the highest); another branch may
  take it first, so renumber at merge if so · Amends D396 (the ticket rule) and D392 (`support_lookup` unused)
- Decision:
  1. **The email join is in `POST /api/support/lookup`**, not in the browser or a second route: after the console's
     audit row and `AdminRpc.supportLookup`, together with the ledger part, the admin Worker calls `DirectoryRpc.get`
     for each distinct `directoryKey` of the matches' identities (at most `SUPPORT_EMAILS_MAX` = 20, in parallel),
     with the request's Access JWT and the lookup's ticket. The answer adds `emails` (each identity's row, or why
     not: `not_found`, `not_read`, `no_directory`, `directory_unavailable`, `directory_refused`, `rate_limited`,
     `failed`), `emailsNote?` and `unverifiedWarning?` (the CLI's text). An issuer failure never fails the lookup;
     a budget refusal emails the security alias (`directory_budget`, the Users routes' `budgetAlert`).
  2. **The issuer records these reads as `support_lookup`**: `DirectoryRpc.get` takes `purpose` (`user_view`, the
     default, or `support_lookup`), which names the `email_admin_audit` row; a `support_lookup` row's `detail` is
     `{provider, sub, lookup, found}`, `lookup` the admin request's id, which is the console's `support.lookup` row's
     `request_id`. The lookup's own audit stays in the console's `audit_log` (D396); the issuer's row says why each
     address was read and points at it. Each read takes one row of the staff member's directory budget, as a view.
  3. **One ticket rule**: the lookup's ticket is console-core `SUPPORT_TICKET_RE` (1–64 letters, digits or `._#:-`),
     the issuer's and `POST /api/users/get`'s, instead of D396's "printable ASCII, no `@`, no edge spaces". The same
     ticket goes into both audits; with two rules a ticket like `ZD-1 refund` would give a lookup the issuer then
     refuses to join.
  4. **The screen** (`/support`, in the nav): query, ticket (required), request IDs (≤ 20) and days, kept in memory only
     (no URL, history state or storage; `go()` moves to literal paths only); nothing read until "Look up". The Users
     search sends a `HANA-`-prefixed Support ID there (run at once when a ticket was typed, else it waits for one);
     a User ID, internal id or wallet still goes to `POST /api/users/find`, and "Wallet directory only" on the screen
     keeps `find` for a code. Every wallet-directory user's block (a `find` answer, a user's detail) has a "Support ID
     lookup" button that fills in the User ID and the ticket already given, not run. It renders every part of the
     answer: a collision's matches list and the `truncated` flag, "Ledger unavailable: <reason>" at the top and in
     each ledger part, the request IDs' events with outcome badges and codes, the IDs with no event. No export.
  5. **SPA tests in a DOM**: `apps/admin/test-spa` runs `public/app.js` in a fresh happy-dom window per test
     (`happy-dom` 21.0.3, already in the lockfile for the console and the SDK, now an admin devDependency), the API
     answered at `fetch`. The source checks stay.
- Why: one request, and the issuer reads only the identities the audited lookup itself found (the browser can't name
  others through this route); the issuer's audit says why each address was read and ties it to the console's row.
- Rejected: the SPA opening each identity through `POST /api/users/get` (audited `user_view`, and each also reads the
  wallet directory, app names and up to 8 scopes on chain: far past a request's call budget, and tied to nothing); a
  second route taking `{provider, sub}` from the browser (any identity, not only the lookup's); keeping D396's looser
  ticket and skipping the join when it doesn't fit (a lookup that silently lacks addresses).
- Trade-offs: a lookup costs up to 20 rows of the staff member's directory budget even when only the activity was
  wanted; a Support ID typed in Users without its `HANA-` prefix still goes to the address search (the lookup screen
  itself takes every form); the issuer's `get` still reads the identity's apps for a `support_lookup`, which the admin
  Worker drops.
- Amended 2026-11-05 by D410: "Wallet directory only" and the Users search's id or wallet sends the ticket to
  `POST /api/users/find`, which now requires it and audits first (`users.find`); a match's sub links open the user at
  `/users/open` from memory (no sub in a URL); the lookup's audit row lists the request IDs (`requestIdList`).


Amends: D392, D396
