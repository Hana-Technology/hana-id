### D410. A search that names one identity needs the ticket; `users/find` is ticketed and audited first; an opened user never reaches the URL; a lookup's audit lists its request IDs
- Date 2026-11-05 · Status: decided while fixing a security review of the day's merges (the review asked for these
  fixes; the rules chosen: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built on `fix/security-review-1105`: console-core `directory.ts`
  (`searchNamesIdentity`, `SEARCH_TICKET_REQUIRED`, `directorySearchInput`'s refine) and `staff.ts` (`users.find`,
  `ORGLESS_STAFF_ACTIONS`, the request-ID list detail); `apps/email-issuer/src/directory-rpc.ts` `search`;
  `apps/admin/src/users.ts` (`usersSearchRoute`, `usersFindRoute`), `src/support.ts`, `src/feed.ts`, `public/app.js`
  (`openUser`, `userLink`, `USER_OPEN_PATH`, the Users search's ticket check, `go(path, state)`);
  `apps/console/src/audit.ts`, `staff-rpc.ts`; tests `apps/admin/test/users.test.ts`, `test/support.test.ts`,
  `test-spa/support.test.ts`, `scripts/test/gen-wrangler.test.ts`, `apps/email-issuer/test/directory-rpc.test.ts`,
  `apps/console/test/{privacy,staff-actions}.test.ts`, `packages/console-core/test/directory.test.ts` · Amends D391,
  D392, D396, D399 · Number: D409 the highest on `develop` when written (D401/D402 held on
  `feat/sandbox-dev-dashboard-blocks`); its sibling was written as D411 and renumbered D412 when
  `docs/email-sharing-decisions` merged D411 first (`feat/local-verify` holds D413); renumber at merge if another
  branch takes D410 or D412 first.
- Context: the review found that (a) `POST /api/users/search` with a `sub` filter returned the identity's full row
  (address included) with no ticket: `get` without its ticket; (b) `POST /api/users/find` took User IDs, internal ids,
  Support IDs and wallets with no ticket and no audit row, though `/api/support/lookup` audits the same ids first
  (D396); (c) the SPA's detail path `/users/<provider>/<sub>` put the sub in browser history and in the edge's and
  Access's request logs, against users.ts's own header and D391; (d) the `support.lookup` row kept only the count
  of the escalation's request IDs, so the audit couldn't say which events were looked at.
- Decision:
  1. **The ticket rule of a search: required when it names one identity.** A `sub` filter (with any other filter) or
     a full address (console-core `isFullAddress`: the exact, indexed match) needs a support reference in the
     `SUPPORT_TICKET_RE` rule; console-core `directorySearchInput` refuses one without (the issuer answers
     `bad_request` with `SEARCH_TICKET_REQUIRED`, before the token, the budget or a row is read), and the admin BFF
     refuses it before calling the issuer. Browsing (a part of an address of ≥ 3 characters, the account kind, an
     app, "unverified only", no filter) stays ticketless, as D392 had it. The rule is on the input, not on the result
     ("an exact match that returns ≤ 1 identity" would need the read before the refusal, and staff couldn't know in
     advance whether to give a ticket).
  2. **`POST /api/users/find` is ticketed and audited first.** It takes a wallet address, a User ID, an internal id
     or a Support ID (console-core `parseUserSearch`; a sub is refused: the directory search's `sub` filter is its
     place) and a ticket (required), and first writes the console's `audit_log` row through
     `StaffRpc.recordStaffAction`: action `users.find`, org-less (refused with an org, as `support.lookup`; never
     emailed by the feed), `target` the id or wallet address as normalized (never a sub), `details {by, ticket}`
     (`by`: `stellar`, `evm`, `userId`, `internalId` or `supportId`). No row, no read (503 / 500). The SPA sends the
     ticket typed in the Users search, and the Support ID screen's "Wallet directory only" its own.
  3. **An opened user lives in memory at one fixed path.** The SPA's detail is `/users/open`; every link to an
     identity (a search row's "Open", a wallet-directory user's identities, the chain's root and members, a lookup
     match's subs) has that `href` and opens the identity from memory (`openUser`). The history entry holds only an
     opaque number (`{user: n}`) into this tab's `opened` map (at most 50), so back and forward move between the users
     opened in the tab, and a reload, a new tab or a copied link shows "No user open" and reads nothing. The old
     `/users/(email|google)/<sub>` path is rewritten to `/users` with `replaceState` and reads nothing. The ticket
     typed in the search is carried (in memory) to the detail and the lookup.
  4. **A lookup's audit row names its request IDs.** `support.lookup`'s details add `requestIdList`: the distinct
     request IDs (≤ 20, each in console-core's request-ID form `[A-Za-z0-9_-]{8,128}`), beside `requestIds` (the
     count, kept so older rows read the same). It is the one detail that may be a list: `recordStaffActionInput`
     refuses a list on any other key or action, and a non-list `requestIdList`.
- Why: every read that names one person now carries a reason in an audit row (the issuer's `user_search` row with its
  ticket, or the console's `users.find`), as `get` and the lookup already did; listing (the C8b screen's browsing)
  keeps working without one. A URL is logged in places the SPA doesn't control (history sync, Access and edge logs);
  memory isn't.
- Rejected: omitting `email` from ticketless search rows (the substring search exists to find an address: a list
  without addresses would make C8b's browsing useless, and the `sub` path would still confirm an identity and its
  history); routing User IDs and Support IDs only to `/api/support/lookup` (it costs up to 20 directory rows and the
  ledger read when only the wallet directory was wanted); keeping the sub in the history state (session history is
  persisted by browsers like the URL is).
- Trade-offs: support must type the ticket before searching a full address (it is already needed to open the
  result); a substring long enough to match one address still lists it without a ticket (bounded by the row budget and
  audited with the term's keyed hash, D389, D390); a reload of an opened user's page needs the search again.


Amends: D391, D392
