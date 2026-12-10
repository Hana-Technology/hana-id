### D947. The staff Users screen lists everyone on opening, 25 a page, without a search
- Date 2026-12-02 · Status: **built** (branch `feat/console-legibility-users-list`, not merged, not deployed;
  **deployed to sandbox-dev 2026-12-02, D950**; its budget being reconsidered, see D950); asked
  for by the Tech Lead 2026-12-02; "load on open, 25 a page" **chosen by the Tech Lead 2026-12-02** (of 25 or 50 on
  opening, or a "Show all users" button) · Relates to D275, D392, D410 · Built: `apps/admin/public/app.js`
  (`usersPage`), `test-spa/support.test.ts`
- **What was there.** The issuer's `DirectoryRpc.search` already took a browse with no filter (keyset pages, newest
  first, no support reference: D410); only the screen required the search box.
- **Decision.** Opening the screen reads the 25 people most recently seen (`POST /api/users/search` `{ limit: 25 }`),
  titled "Everyone, most recently seen first"; the search box is optional ("empty lists everyone") and every
  directory page is 25 rows (was 50). Next reads the page after with the list's own filters; Previous and Next again
  show pages already read from the tab's memory, and coming back to the screen shows the last answer, so neither
  reads again. Each opening that reads counts 25 rows against the staff member's directory budget (500 an hour, 2 000
  a day): about 20 fresh openings an hour. Searches naming one person still need the support reference.
- Address impact: **none**.


Superseded by: `packages/console-core/src/directory.ts`, `apps/email-issuer/src/rate-limiter.ts`, `src/directory-alert.ts`, `src/directory-rpc.ts`, `apps/admin/src/users.ts`, `public/app.js`: At most 300 records in any 5 minutes (a sliding window, refused with when to try again, nobody emailed); the UTC day's count only alerts: past 2 000 the issuer emails the alias once that day from the staff member's limiter object (retried for about a day, a visible failure if it never goes) and reads go on, so a staff session reads up to 86 400 a day instead of 2 000; each staff member sees their own counts on Your account (D951, the Tech Lead 2026-12-02, for the testnet stage) (was: D275 and D390 (and D947's arithmetic): each staff member capped at 500 user records an hour and 2 000 a UTC day, a read past either refused and the security alias emailed `directory_budget`)
