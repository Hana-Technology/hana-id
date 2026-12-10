### D951. Each staff member reads at most 300 user records in any 5 minutes; past 2 000 in a UTC day the security contact is emailed once and reads go on; the hourly and daily caps are gone
- Date 2026-12-02 · Status: **built** (branch `feat/staff-directory-rate-limit`, from `next`, not merged, not
  deployed); **decided and accepted by the Tech Lead 2026-12-02**; to revisit before mainnet · Amends D275, D390
  (row of "Superseded or amended"), and D947's arithmetic · Built: console-core `src/directory.ts`
  (`DIRECTORY_READ_LIMIT`, `DIRECTORY_READ_WINDOW_MS`, `DIRECTORY_DAILY_ALERT_AFTER`, `directoryReadCountInput`);
  `apps/email-issuer/src/rate-limiter.ts` (`takeDirectoryRows`, `settleDirectoryRows`, `directoryAlerts`, `alarm`,
  `directoryReadCount`), `src/directory-alert.ts` (the mail, its sender, the back-off), `src/limits.ts`
  (`DIRECTORY_READ_POLICY`, `DIRECTORY_ALERT_DELIVERY`), `src/directory-rpc.ts` (`readCount`);
  `apps/admin/src/users.ts` (`readLimitMessage`, `directoryReadsRoute`), `src/support.ts`, `src/routes.ts`,
  `public/app.js` (Your account; the Email issuer page's two alert labels), `public/app.css`
- **What was there.** Since D275 and D390 each staff member had two fixed windows in their own `RateLimiter` object
  (`staff-dir:<sha256 of the email>`): 500 user records a clock hour and 2 000 a UTC day (provisional). A read past
  either was refused (`rate_limited`) and the admin Worker emailed the security alias `directory_budget`. So a stolen
  staff sign-in read at most 2 000 records a day, and so did a staff member doing real support work: about 20 fresh
  openings of the Users screen an hour (D947, 25 a page) used the hour.
- **The Tech Lead's reasoning.** A determined attacker goes for the database (the issuer's D1, a Cloudflare account
  member or token), not the portal, so a hard cap mostly gets in staff's way. What the portal needs is a brake on a
  runaway script, and a heads-up when someone reads unusually much.
- **Decision.**
  - **The block is short**: at most **300 records in any 5 minutes** per staff member. A read past it is refused, and
    the refusal says when to try again: "You’ve read 300 user records in the last 5 minutes, the most allowed. Try
    again at HH:MM UTC." (the time rounded up to the minute, so it is never one at which reads are still paused). The
    Users screen titles it "Too many user records read in a few minutes" and adds "This pause ends by itself at HH:MM
    UTC. Your count is on Your account (the link under your name)." Nobody is emailed for it.
  - **The daily count only alerts**: past **2 000 records in a UTC day** the security contact (the security alias, the
    same address as every security alert) gets one email per staff member per day, "`<staff>` has read over 2 000
    user records today", which says in plain words that their reads were not stopped and what to do. Reads go on.
  - **The staff member's own count** is on an out-of-the-way page, **Your account** (`/account`), linked as "Your
    account" under "Signed in as …" at the foot of the menu, not from the menu and not on the Users screen: the last
    5 minutes against 300, today against 2 000, and whether security was emailed. It reads the staff member's own
    numbers only (`GET /api/me/directory-reads` → `DirectoryRpc.readCount`: the staff identity is the Access token's,
    no parameter names anyone), counts nothing and writes no audit row. Near the limit (240 or more) it says "Close to
    the limit"; at it, "Reads are paused until HH:MM UTC".
  - The numbers are constants in console-core, as before.
- **How it is built.**
  - **The window**: an exact sliding log in the staff member's existing `RateLimiter` object (`directory:recent`: one
    `[at, rows]` entry per instant, at most 300 entries since each holds at least one row). A read is granted as many
    rows as the last 5 minutes have left, up to the page (a page past it is cut, `budgetCut` in the audit as before);
    the try-again time is when enough of the oldest entries leave the window for one more row. Rejected: 1-minute
    buckets (simpler, but up to 600 rows could pass in a real 5-minute span and the retry time is only approximate).
    The check and the grant are synchronous in one Durable Object call, so concurrent reads can't pass 300.
  - **Only what was returned counts**: after the read the rows not returned go back to their entry and their day (a
    miss, an empty page or a failed batch costs nothing); a refused read reads, audits and counts nothing. Pages the
    Users screen shows again from the tab's memory (D947) aren't read, so they cost nothing.
  - **The day's count** kept its old key (`directory:rows:1d@<day>`) in the first build. After PR 183's review it
    lives in the one state row (below); the old key is read once, when that row is first created, so no count is
    lost on deploy. **The alert** is sent by the email issuer itself, from the staff member's limiter object (after the
    security review below; the first build had the admin Worker send it, which a failed send left to a later read):
    - **Claimed in storage**: the settle that takes the day past 2 000 writes the day's alert state
      (`directory:alert@<day>`: the staff email, the count, `attempts: 0`) and sets the object's alarm for now. The
      read answers at once: it neither waits for nor carries the email, and no later read is needed.
    - **Sent from the alarm**: the alarm records each try (`attempts + 1`, the next try's time) **before** it calls
      the provider, then sends to `SECURITY_ALIAS` (`kind: 'alert'`, bypassing SendGrid's suppression lists like the
      issuer's other alerts; the same manifest address, `email.securityAlias`, as the admin's alerts). On success it
      writes `sentAt` and never sends that day's alert again. Only one `alarm()` runs at a time; what can overlap is a
      read arriving while the alarm waits for SendGrid, and it sees the recorded try and leaves it (corrected after
      PR 183's review: the first wording said concurrent alarm runs).
    - **Retried with back-off**: a failure waits 1, 2, 4, 8, 16, 32 minutes, then hourly: **30 tries, about a day**
      (`DIRECTORY_ALERT_DELIVERY` in `src/limits.ts`). Each failure logs `directory_alert_retry` (warn), from the 6th
      `directory_alert_stuck` (error). After the 30th it writes `failedAt`, logs `directory_alert_not_sent` (error)
      and counts `alert:directory_daily:not_sent` in `email_daily`, which the admin's Email issuer page shows in its
      Alerts table as "NOT SENT: …" (the `notice_stuck` / `notice_not_sent` pattern of the admin's notices: error
      logs while it retries, a named failure when it gives up). `docs/operations.md` has what to do.
    - **A settle that never arrives**: a take that could pass 2 000 also stores a check a minute later; the alarm
      then claims from the stored count, so the alert doesn't depend on the read finishing.
    - **Survives eviction**: the claim, the tries and the staff email are in the object's storage and the alarm is
      durable, so a restarted object carries on where it was.
    - **At least once, not exactly once**: if the object stops after SendGrid accepted the email but before `sentAt`
      is written, the next alarm sends it again. Every other path sends it once.
  - **Fails closed**: a staff check that can't run, a limiter that doesn't answer or a D1 that is down reads
    nothing (`503 directory_unavailable` / `500`), as before. A settle that fails leaves the rows counted.
  - Unchanged: the staff identity checks in both Workers, the audit row in every read's D1 batch, the support
    reference rule (D410), the Support ID lookup's 20 per lookup, the alert recipients.
  - **No migration.** Deploy the issuer first, then the admin Worker (Your account needs `readCount`). Either order
    is safe: an older admin Worker shows the issuer's own refusal words (the alert is the issuer's either way); a newer
    admin Worker on an older issuer keeps the old caps, says "Try again in a few minutes" and its Your account answers
    `503`. The issuer needs `SECURITY_ALIAS` and its SendGrid key, as for its other alerts.
    **Rollback** (corrected after PR 183's review): the older issuer reads the old day key, which this build no longer
    writes, so it sees at most the day’s count as it was at the deploy and counts on from there under its old caps (500 an
    hour, 2 000 a day): a staff member can read up to another 2 000 that day. Its alarm drops the new keys, which is
    harmless. **It also drops an alert still retrying**: the older code doesn't know the alert's state, so a day's
    alert not yet sent is never sent (`docs/operations.md` "Users screen (C8b)", Rollback, says to check for one
    first).
- **Honest numbers.** **Before, one staff session could read at most 2 000 records a UTC day** (and 500 an hour).
  **Now it can read up to 300 every 5 minutes, that is up to 86 400 a UTC day** (3 600 an hour; more than the
  directory holds today), **with one alert email once 2 000 is passed**, and nothing stops the reads. The day count
  never refuses: that is the Tech Lead's explicit decision, not an oversight. The alert depends on someone reading it:
  the email points at the runbook's steps to stop their access (after PR 183's review: the Access policy alone doesn't
  end a session already issued); until then their sign-in keeps reading (1 h Access sessions; 8 h on sandbox-dev,
  D437). `docs/security.md` "What a compromise gives" has the row.
- **Security review (2026-12-02), two findings on the first build.** (1) "The day count never refuses": kept as
  decided; the arithmetic above is now stated plainly here and in `docs/security.md`. (2) "Alert delivery fails open":
  the first build had the read hand the admin Worker the alert, so a failed send was retried only if the same staff
  member read again, and a script that stopped right after passing 2 000 might never be reported. Fixed as above: the
  issuer's object claims the alert durably and its alarm sends it, retries and, if it never goes, says so.
- **Accepted by the Tech Lead 2026-12-02 for the testnet stage. To revisit before mainnet** (with real users in the directory): whether 300
  in 5 minutes and an alert at 2 000 still fit, and whether the alert should also page someone.
- **Tests.** Issuer (`test/directory-rpc.test.ts`): exactly 300 and one over; a page cut to what is left; the window
  sliding (and its try-again time); a refused read costs nothing and writes no audit row; concurrent reads never pass
  300; only returned rows counted; UTC midnight; a removed staff member refused, re-added with the count kept; the
  limiter or the staff check unavailable fails closed; `readCount` own counts only, no audit. The alert: claimed and
  sent with no further read (also through the real alarm, `runDurableObjectAlarm`); once a day, again the next UTC
  day; a failed send retried by the alarm after 1, 2, 4 minutes and sent exactly once; concurrent alarm runs send
  once; 30 failures end in `failedAt`, `directory_alert_not_sent` and the `not_sent` count, never sent after; no alias
  retried until one is set; a restarted object (a new instance over the same storage, as after eviction) sends the
  claimed alert once; a settle that never arrives still alerts; the read's answer carries nothing of the alert; the
  mail's words, one-line subject and escaped HTML. Admin (`test/users.test.ts`, `support.test.ts`, `email.test.ts`,
  `routes.test.ts`): the 429 with `Retry-After`, `retryAt` and its words, nobody emailed; `GET
  /api/me/directory-reads`; the lookup's note. Scripts: the Users routes send no email and call only `get`,
  `readCount`, `search`. SPA (`test-spa/directory-reads.test.ts`, `email.test.ts`): the link's place, the page's
  states, the refusal's words, nothing about limits on a screen that read fine; the Email issuer page's two alert
  labels. E2E (`apps/e2e/tests/admin-portal.spec.ts`): the link and the
  page against the stack's real issuer. Screenshots for the Tech Lead (desktop and phone) outside the repository.
- **PR 183's review (2026-12-02) and the Tech Lead's decision on it.**
  - **The reviewer's finding (A): calls weren't bounded.** Only rows returned were counted, so a call that found
    nobody (a search with no match, a missing user) cost nothing against the limit, yet each still wrote an audit row
    and its index rows to D1 and two rows to the object, and a search by part of an address scanned the directory.
    One session could make calls without limit and spend the account's Workers Free allowances (100 000 D1 rows and
    100 000 Durable Object rows written a day, 5 million D1 rows read): past them every D1 query on the account fails
    until midnight UTC, email login included.
  - **The Tech Lead's decision (2026-12-02, "go with 1"): a cap on calls per staff member**, in the same limiter
    object and the same exact sliding window, checked with the record limit in one synchronous call. It counts every
    call that reaches the limiter (a search, the list on opening the Users screen, an opened user, a Support ID
    lookup's read), whether or not it returns rows, and a call is never given back. `readCount` is free and is not a
    call. The number is a constant in console-core, `DIRECTORY_CALL_LIMIT`.
  - **The number: 30 in any 5 minutes, not the 60 proposed.** Measured in the issuer's tests (1 000 identities in
    `user_emails`): every call writes **4 D1 rows** (the audit row, its two indexes `email_admin_audit_staff` and
    `email_admin_audit_at`, and the AUTOINCREMENT counter in `sqlite_sequence`). Before this change each also wrote 2
    to 4 object rows and set the alarm twice. 60 calls in 5 minutes is 17 280 a day, 69 120 D1 rows written for one
    session and 138 240 for two: over the 100 000. **30 is 8 640 calls a day: 34 560 D1 rows written for one session,
    69 120 for two**, leaving about 31 000 for everything else on the account; and at most 17 280 object rows (34 560
    for two). 30 is the largest round number that fits two sessions' writes with room for normal traffic. A person
    doing support (open the list, search, open a user, a lookup: 3 or 4 calls a ticket) doesn't reach it. A Support
    ID lookup reads each of the person's identities with its own call (at most 20; most people have one or two), so
    a lookup of someone with many identities uses several, and past the limit the rest say "not read".
  - **Cheaper per call** (the audit row unchanged): the window, the day's count and yesterday's are now one stored
    row (`directory:state`, entries `[at, rows, calls]`), so a call writes **1 object row** (2 when rows go back), the
    staff email is written only when it changes, and the alarm is no longer reset on every call (it is moved only to
    a due alert or check, or set when the object has none). **A refused call writes nothing**: no D1 row, no object
    row, no alarm (tested), and costs one request to the admin Worker and one to the object. Dropping the
    AUTOINCREMENT would save one more D1 row per call but needs a migration: not done, for the Tech Lead.
  - **The worst day per session, corrected: 8 640 calls and up to 86 400 records a UTC day** (the record limit
    unchanged), 34 560 D1 rows and at most 17 280 object rows written.
  - **D1 rows read (decided 2026-12-03, option a: below).** A search by part of an address (`instr(lower(email), ?)`) can't use an
    index, and runs twice per call (the page, and the audit row's count of it, in the same batch), so it reads about
    2 × the directory's rows + 30 (measured: 2 028 rows for a match and 2 004 for none, with 1 000 identities). 8 640
    such searches a day read about **2.0 million rows with 100 identities, 4.6 million with 250, 17.5 million with
    1 000**, against 5 million: the call cap keeps one session's worst day inside the allowance only while the
    directory holds under about 270 identities (about 130 for two sessions). Browsing, an exact address and opening a
    user read a handful of rows each. The directory's size on sandbox-dev wasn't read for this (it is one `SELECT
    COUNT(*)` the Tech Lead can run). Options, none built: (a) a smaller cap for searches by part of an address only
    (for example 5 in 5 minutes: 1 440 a day, under 5 million up to about 1 700 identities); (b) a trigram or prefix
    index (an FTS5 table, a migration) so a part-address search stops scanning; (c) the audit row's count taken
    from the read's own result instead of a second scan, which halves the rows read but means writing the audit row
    after the read (weaker: today it is in the same batch, before); (d) the Workers Paid plan before mainnet, where
    rows read are billed instead of refused.
  - **The other findings (B), fixed.** (1) The alert's delivery is described as one try at a time, not "at most
    once" (corrected above and in `docs/security.md`, `docs/api.md`): a duplicate is possible if the object stops
    between SendGrid accepting it and recording it. The alarm is moved only earlier for a due alert, never past one.
    (2) A failing alert shows on the Email issuer page within about 30 minutes: from the 6th failed try the day
    counts `alert:directory_daily:retrying` once ("NOT SENT YET, STILL TRYING: … Security hasn’t been told yet"),
    taken off when it is sent or when it gives up (then `not_sent` is counted); `misconfigured` (no alias or key,
    SendGrid 401 or 403) shows from the first failure, as it can't fix itself, and is still retried. (3) The alert
    email and the runbook say how to stop a stolen sign-in: removing someone from the Access policy doesn't end a
    session they already have (8 h on sandbox-dev) and `admin.staffEmails` only takes effect on a regenerate and
    redeploy; so revoke their Access sessions, remove them from the staff list and redeploy the issuer (its own
    check stops reads at once), then the admin Worker and the Access policy, then check the Audit. The email stays
    short and points at `docs/operations.md` "Stopping a staff member’s access at once" by name; its "Still allowed"
    line names both limits. (4) The staff email is held in plain text in the limiter object (`directory:who` and the
    alert state); its life is now bounded: deleted with the last of the read state (2 days after its day) and the
    alert state (3 days), so at most 3 days after the last read (tested; `docs/security.md`). (5) A rollback of the
    issuer drops an alert still retrying (above). (6) The window runs on the object's own clock, as the API's limiter
    since D935, not a time the caller took before its Access check: the caller's time is honoured only when the
    env's `LIMITER_TRUST_CALLER_CLOCK` is `1` and its `ENV_NAME` is the tests' `local-test` (a config test checks no
    generated config, `.dev.vars` or manifest sets it). (7) The separate `alarmBy(now)` after a claim was redundant
    (the settle's alarm call already brings the alarm to the due claim): removed, and a test checks the alarm is
    due at the claim. (8) The Users screen says the time once: the refusal's sentence with the time, then "Your
    count is on Your account (the link under your name)."
  - **The wording.** Refused by calls: "You’ve made 30 user look-ups in the last 5 minutes, the most allowed. Try
    again at HH:MM UTC." under the title "Too many user look-ups in a few minutes" (by records unchanged). When both
    are full, the one that frees up later is named, with its time. The issuer's own words (an older admin Worker
    shows them): "Look-up limit reached: 30 user look-ups in 5 minutes. Try again in N min." Your account shows
    "Look-ups in the last 5 minutes N of 30" and "Records in the last 5 minutes N of 300", "Close to the limit" from
    24 look-ups or 240 records, and "Look-ups are paused until HH:MM UTC" or "Reads are paused until HH:MM UTC"
    (whichever ends later). The answer's `rate.kind` and the admin's `error.limitKind` (`records` or `calls`) tell
    them apart; an older issuer sends neither and the page shows records only.
  - **Deploy**: no migration; the issuer first, then the admin Worker, as before. An older admin Worker with this
    issuer shows the issuer's words for a look-up refusal and records only on Your account.
  - **Tests added**: exactly 30 calls and the 31st refused with its time; calls that found nothing counted and never
    given back; 45 concurrent calls, 30 granted; both limits full, the later time wins; what a call writes (1 object
    row, 2 for a short page, none and no alarm for a refusal or a count); every endpoint counted through the RPC (the
    list, an empty search, an opened user, a missing one, a Support ID lookup's read) and `readCount` not, past 30
    refused in its own words with no audit row; the object's own clock (a stale caller time ignored outside the
    tests' env); the "still trying" count from the 6th try and at once for `misconfigured`, off when sent; the staff
    email gone 3 days after the last read; the mail's text pinned. Admin: the 429's words and `limitKind`, `calls` in
    the count route (and `null` from an older issuer); the SPA's two counts, near and paused by either, the later
    pause winning, the time once; the Email issuer page's new label; e2e: both counts from the stack's real issuer,
    Check again not counted. A mutation check (the call cap switched off) fails 5 issuer tests.
- **The Tech Lead's answers (2026-12-03).** 30 look-ups in any 5 minutes: "ok". The rows-read question: "go with a".
  Screenshots: "look ok".
  - **Built (option a): a broad-search limit, 5 in any 5 minutes per staff member**
    (`DIRECTORY_WIDE_SEARCH_LIMIT` in console-core). It is in the same limiter object and the same window, checked in the
    same synchronous call as the record and look-up limits, and refused before any D1 query, writing nothing. A broad
    search also counts as one of the 30 look-ups. Neither is given back.
  - **Which calls are broad: exactly those no index narrows**, and each narrow one reads through an index pinned in
    its SQL (after the independent review of 8959e05b: below). console-core `directorySearchShape` names the shape:
    `address` (a full address, with any filters), `identity` (a sub with its provider) or `list` (no address, sub or
    filter, every page). The issuer pins the matching index with `INDEXED BY` (`USER_EMAILS_INDEX` in
    `directory-rpc.ts`). No shape means broad (`isWideDirectorySearch`). Checked against D1's own `rows_read`, and
    against SQLite's `EXPLAIN QUERY PLAN` for every narrow statement, in the issuer's test "what each kind of search
    reads" (1 000 identities, half Google, plus a dotted Gmail address stored in both forms):

    | Call | Index (plan) | D1 rows read (page + the audit row's count) | Broad |
    |---|---|---|---|
    | the list on opening (no filter) | `user_emails_last_seen` (SCAN USING INDEX, stopped at the page) | 130 | no |
    | the list's later pages | `user_emails_last_seen` (SEARCH `last_seen_ms<?`) | 132 | no |
    | a full address | `user_emails_email` (SEARCH `email=?`) | 10 | no |
    | a full Gmail address (two candidates) with a Google filter | `user_emails_email` | 14 | no |
    | the same with "unverified only" | `user_emails_email` | 14 | no |
    | a full address with an app filter | `user_emails_email`, then the apps key per row | 12 | no |
    | a sub with its provider | the primary key (SEARCH `provider=? AND sub=?`) | 7 | no |
    | an opened user (`get`), a Support ID lookup's read (`get`) | the primary key, and the apps table's key | 10 | no |
    | a part of an address (found / not found) | none: `instr(lower(email), ?)` | 2 055 / 2 008 | yes |
    | a sub alone | none (the key starts with the provider) | 2 010 | yes |
    | a provider filter | the key's first column, then a sort of every row of that provider | 1 968 | yes |
    | an app filter | none (a correlated lookup per row) | 2 008 (no match) | yes |
    | unverified only | the key's first column (every Google row) | 1 006 | yes |

    `readCount` and `auditSince` read no directory row and count nothing. Every page of a broad search counts as one
    more (a later page is the same kind of search).
  - **Fixed after the independent review of 8959e05b** (verdict "merge after fixes"):
    - **High: a full address with a provider filter or "unverified only" scanned.** Classified narrow, but with no
      `sqlite_stat1` the planner took the primary key's `provider = ?` over the `email` index: every row of that
      provider, twice (the reviewer measured 501 + 500 rows at 1 000 identities). The list's first page also rested on
      the planner (plain SQLite chose a full scan). **Fix: every narrow shape names its index in the SQL** (`INDEXED
      BY`, the opened user's statements too, including the apps table's key), so the planner can't fall back to a
      scan, and a missing index fails the read instead of scanning. The plan assertion fails when the pins are removed.
    - The issuer's own words said "Wide … or by a filter": now "Broad search limit reached: 5 searches by part of an
      email or with a filter in 5 minutes. A full email address can still be searched. Try again in N min."
    - A refusal kind the page doesn't know got the records title: now "Reads are paused for a few minutes".
    - Wording: "by a filter alone" (a filter with a full address is narrow); "with a support reference" wherever a
      full email search is offered (the Users screen asks for one); "each Next page counts as one more"; and when
      every read is paused but broad searches stay paused longer, the note gives both end times.
    - The threshold is per staff member, not per session (below).
  - **Fixed on the way: the list's later pages read the whole table twice.** The cursor's `OR` kept the query from
    the `last_seen_ms` index, so a page after the first read 2 002 rows. A leading `ue.last_seen_ms <= ?` (implied by
    the cursor, so the same rows in the same order) lets the index start at the cursor: 132 rows. So paging the list
    stays a narrow call. The cost test fails without it.
  - **The arithmetic** (N: identities in the directory). The limits are per staff email, so a stolen sign-in, or a
    staff member's own day, costs at most:
    - 1 440 broad searches a day (5 × 288 windows), each at most 2N + 60 rows read;
    - 7 200 other calls, each at most about 132 rows read (the list's pages; every other narrow call reads 14 or fewer).
      The 132 rests on two assumptions the re-check of 2d7a95fc found: sign-in times are distinct (a list page's cost
      grows with the rows sharing one `last_seen_ms` at a page boundary, about 4N measured with every row tied;
      unlikely, as the time is written per login), and each row's app count grows with the apps per identity. The
      later fix is an index on `(last_seen_ms, provider, sub)`;
    - so about **2 880 × N + 1.04 million rows read a day per staff member**, against the account's 5 million.
    - With 1 million a day kept for everything else (logins and the rest), 4 million are left for staff reads:
      - one staff member stays inside up to about 1 030 identities;
      - two staff members up to about 330;
      - three up to about 100;
      - four not even with an empty directory (4 × 1.04 million is past 4 million).
    - **So the search index (option b) must be built before the directory reaches 300 identities, on any env.**
      `docs/mainnet-readiness.md` 4.26 tracks it. The monthly free-tier check in `docs/operations.md` counts
      `user_emails` and flags it at 250.
    - **The 300 assumes at most two staff members** (`admin.staffEmails`: sandbox-dev has 2, Cloudflare Access is
      kept at 2 seats; the schema allows 50). **Before adding a third, build the search index first.**
    - Before option a, one staff member alone passed 5 million at about 270 identities.
  - **Wording.** On the Users screen, under the title "Too many broad searches in a few minutes": "You’ve made 5
    broad searches (by part of an email address, or by a filter alone) in the last 5 minutes, the most allowed.
    Searching by a full email address, with a support reference, still works. Try again at HH:MM UTC."
    - It says "broad searches", not "part-address searches", because the provider, app and unverified filters and a
      sub alone scan too, and are counted.
    - "Searching by a full email address … still works" was checked: that search reads through the pinned `email`
      index (10–14 rows) whatever filters come with it, and the Users screen needs a support reference for it, so
      the sentence says so. The issuer names the broad-search limit only while the record and look-up limits have
      room, so the sentence is true whenever it is shown. When either of those is full too, the refusal names it
      instead, with the latest time.
    - The issuer's own words, shown by an admin Worker that doesn't know the kind: "Broad search limit reached: 5
      searches by part of an email or with a filter in 5 minutes. A full email address can still be searched. Try
      again in N min."
    - A refusal kind the page doesn't know: the title "Reads are paused for a few minutes", with the server's words.
    - Your account adds a third count, "Broad searches in the last 5 minutes N of 5", with "A search by part of an
      email, or by a filter alone; each Next page counts as one more. A full email doesn’t count." under it.
    - From 4 it shows "Close to the limit": "At 5 broad searches in 5 minutes, broad searches pause for a few minutes;
      you can still search by a full email address (with a support reference)."
    - At 5 it shows "Broad searches are paused until HH:MM UTC": "You’ve made 5 broad searches in the last 5 minutes,
      the most allowed. You can still search by a full email address (with a support reference) and open a user.
      Broad searches start again by themselves."
    - A pause of every read (records or look-ups) is shown instead when there is one. If broad searches stay paused
      longer, it ends: "Broad searches stay paused until HH:MM UTC."
    - The search box's hint now ends: "Searching by part of an email, or by a filter alone, is a broad search: only a
      few are allowed every few minutes, and each Next page counts as one more. A full email isn’t limited this way."
      It gives no number, as before.
  - **Version skew.**
    - Before the admin Worker is deployed, the older one shows the issuer's own words for a broad-search refusal.
    - The admin Worker answers a refusal kind it doesn't know (a newer issuer's) in the issuer's words, with `retryAt`
      and no `limitKind` (tested), and the page titles it "Reads are paused for a few minutes" (tested).
    - With an issuer from before the broad-search limit, the count route's `wide` is `null` and Your account shows two
      counts.
    - A limiter state stored by the earlier build (entries without the column) reads as no broad searches.
    - No migration; the issuer first, then the admin Worker, as before.
  - **Tests**:
    - 5 broad searches pass and the 6th is refused, with its time, while narrow calls pass;
    - 12 at once: 5 granted;
    - the three limits together: the latest time, and the right kind;
    - a refusal writes nothing;
    - through the RPC, which calls count (the table above), and a refusal makes no D1 query and writes no audit row;
    - the measured cost per kind (narrow at most 135 rows, broad at least N and at most 2N + 60), and SQLite's plan
      for every statement of every narrow read naming its pinned index;
    - the earlier state's form;
    - the shape and classifier table in console-core;
    - the admin's words, `limitKind`, the unknown kind and the `wide` field;
    - the SPA's third count, near and paused, both end times, the titles (the unknown kind's too), and the hint.
    - Mutation checks:
      - switching off the limit in the object fails 6 issuer tests;
      - not passing the flag from the RPC fails the RPC test;
      - dropping the cursor fix fails the cost test;
      - dropping the pinned index fails the plan check.
- Address impact: **none.** Staff portal limits only; no contract, key, path or derivation change.


Amends: D275, D390, D947
