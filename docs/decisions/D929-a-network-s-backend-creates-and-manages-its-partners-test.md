### D929. A network's backend creates and manages its partners' test apps with its platform key, only on apps it created, on its own scopes; every web address it proposes waits 24 h, held by the database; nothing it sends confirms, waives or speeds anything
- Date 2026-11-25 · Status: **built** (the design is the spec's A1, A4, A5, A8 and A9, the Tech Lead's D913, D914, D917,
  D926 and D928); every point marked "to confirm (the Tech Lead)" below was decided while building · Relates to D915,
  D916, D918, D919, D922, D924, D925, D926, D927, D928 · Built: `apps/api/src/platform/ops.ts`, `routes.ts`,
  `refusal.ts`, `events.ts`, `request.ts`; the reach in `apps/api/src/changes/{cas,apps,lifecycle}.ts`; the platform's
  proposals in `origins.ts`; the partner bit's holder in `suspension.ts`; the platform minimum in `lifecycle.ts`
  `ackNotice`; migration 0033; console-core `platform-ops.ts` and `names.ts` `appNameLookalikeKey`; the CLI's refusal
  (`scripts/lib/admin-apps.ts`, `admin-sql.ts`); `ledger-check`'s later-migration rule; the admin's retention step
- **What it does.** Nine routes under `/v1/platform/…` (`docs/api.md` "Platform app operations"): list and read the
  apps (an allowlisted view), create a test app on a scope staff marked as shared (its User ID mode and creator from
  the scope's row in the batch, its first key, its web addresses as platform proposals), propose and remove web
  addresses, cancel the platform's own waiting ones, suspend and resume, create and revoke publishable keys. **Only on
  the reach** (H1): apps the key's org created through the platform, on a test scope the key names, not deleted;
  anything else answers exactly as an app that doesn't exist. Every write reuses the console's and staff's writer;
  the reach is a property of the writer (`Writer.reach`) that every plan read and commit row adds, with the key in
  force and the org's switch on and, but for a kill switch, not frozen, so a state that moves between the read and the
  batch writes nothing. A web address the platform proposes waits **at least 24 h after its announcement** in every env
  but a `local*` test env (`isLocalTestEnv`), with no waiver and no expedite; the database holds that time. The
  cancel finds only the platform's own waiting web addresses (H2). Idempotency for the ledger's life (L3); the partner
  bit's holder (L4); look-alike names on one scope (L15); `INSERT … SELECT` of the mode (L16); the live rules (M7).
  **Nothing it sends confirms anything or brings a web address into force sooner**: that is P10's owner confirmation.
- **Tests.** `apps/api/test/platform-ops.test.ts` (46: the create and every refusal, one answer for every scope it
  can't use; the live rules on a test scope; look-alike names; the mode and creator from the batch; the app limit at
  and past 10, a deletion freeing a place, staff raising it; the creation windows (2 an hour, 5 a UTC day, refusals not
  counted, the quota event once); the widget's origin on two apps and in each app's 20; the waiting cap; the view's
  allowlist and states; the list's reach, pages, filter and refusals; **the reach** for every route on a live app, a
  staff-created app, another scope and another org, byte for byte against an app that doesn't exist, nothing changed;
  **the scope given to another org between the read and the batch**, for every write; **the 24 h**: the ack, the gate
  not a millisecond early, no `no_session` on an unused scope, staff's expedite `forbidden`, a second ack, the hourly
  job before time, no platform route; **19 bare D1 writes** that would bring one in sooner, each refused; a `local*`
  env's own delay; a member's proposal unchanged; proposals counted per address, 20 an hour, 30 a day; remove; **H2**:
  a member's, staff's and a policy change `not_found` byte for byte, the other key's proposal cancelled; **L4**: the
  platform's own suspension, a member's, a member taking it over (`takenOver`), a take-over between the read and the
  batch, Journear's bits, a suspension older than 0033; keys to 5 and the last one's warning; **idempotency for every
  write**: the retry's first result and nothing written, another body or path `idempotency_conflict`, the other key
  `conflict`, after 7 days `already_applied`, two orgs under one key, a refused write's key reused; the switch off, a
  freeze and the key revoked between the read and the batch for every write (the kill switches go ahead while frozen);
  the key expiring inside the write by the database's clock; a frozen org's kill switches and refusals; switched off;
  **two keys racing** for the last app and for one web address; the breaker at 10 with a refund; the reserve after an
  emptied bucket, the console's budget untouched; every route within its cost with rows read pinned; a retry's cost;
  revocation by the key, an owner and staff, the switch-off and the freeze cancelling what these operations wrote;
  the "also used on other apps" line over ten platform apps; the operations' import allowlist),
  `migration-0033.test.ts` (rows, every table, index, trigger and view of before, only its own objects, the ledger's
  tables' shape kept; `platform_requests` against insert, update, replace, upsert, delete-then-insert and an early
  delete; the waits and the change's every rule by bare writes; the partner bit's rules and a replacing insert; applied
  again; every trigger after the last migration with a `LATER` list), `platform-request.test.ts` (the eleven routes,
  no template naming a confirm, the costs, the routes' allowlist with each addition justified),
  `platform-keys.test.ts` (its platform proposals now written as P4 writes them), `scripts/test/admin-apps.test.ts`
  (the CLI refusing a platform proposal, writing nothing), `scripts/test/ledger-check.test.ts` (a later migration's
  trigger required only once applied), the admin's retention tests (`platformRequestsDeleted`).
- **Decided while building, to confirm (the Tech Lead):**
  1. **The earliest time in a table of its own** (`platform_origin_waits`: the proposing key, the wait from the
     announcement, the earliest time written once by the ack), not A7's `guarded_changes.unconfirmed_active_from`:
     `ledger-check` (0027's deploy step, D924) refuses any later migration that reshapes the ledger's tables, and 0033
     may be applied in the same deploy as 0027. Ten triggers on `guarded_changes` and two on `app_origins` hold it
     (matched by app and web address, so clearing `change_id` doesn't help). P10 replaces
     `guarded_changes_platform_not_early` and the two `app_origins_platform_not_early*` with versions that allow the
     confirmation's time, and should keep its confirmation record out of `guarded_changes` too (or teach `ledger-check`).
  2. **`ledger-check` requires a later migration's objects only once the database recorded that migration** (with no
     record, only those of 0027 and before): 0033's triggers name `guarded_changes`, and a snapshot pair around 0027
     alone read them as missing. The reference now carries the file that created each object. **Open, for P10:** an
     object a later migration replaces is compared to its final SQL, so a database between 0033 and P10's migration
     would read P10's replaced triggers as changed.
  3. **The key's expiry is also checked by the database's clock** in each write's commit (a key that expires between
     the read and the batch writes nothing).
  4. **Proposals counted per web address, 20 an hour** (A5 says 10; a create may carry 20, the widget's origin and a
     partner's pages: one full app's worth fits) and 30 a UTC day; at most 30 waiting across the org, refused as `429
     platform:waiting_origins` with a retry of an hour. Creations 2 a clock hour, 5 a UTC day. Fixed windows; only
     committed writes count.
  5. **Idempotency's answers**: the body, method or path checked before the key (another body is
     `idempotency_conflict` from either key; the same from the other key `conflict`); a record older than 7 days is
     ignored even before the purge; a refused or failed write records nothing, so its key can be used again; two
     copies of one request at once: one writes, the other `already_applied` (it has no read left for a replay). The
     records are purged in `AdminRpc.purgePlatformCalls`' batch (`platformRequests`), not a method of their own.
     (After PR 157's review: the quota is taken after the plan read, so a retry is answered by its replay even when its
     window is full, and a quota is given back only when no ledger row exists: below.)
  6. **The view**: the 20 newest publishable keys; web addresses from the gate's rows; `confirmedAt` null until P10;
     `byJournear` for bits 1 and 2 together; the list ordered by app id, its `cursor` an app id, 50 a page.
  7. **Create**: one `forbidden` for every scope it can't use (not on the key, not the org's, not a test scope, not
     marked, none); the look-alike check against every app of the scope not deleted, any creator (the network's own
     site included), and two creates racing on one scope held by the scope's apps as read; the app limit counts
     undeleted platform-created apps (a deleted one frees its place).
  8. **The partner bit**: staff setting bit 4 hold it as a member would; a member's take-over writes its row only when
     the platform held it; NULL with the bit set reads as a member's (no backfill); a trigger keeps the holder only
     while the bit is set, and a replacing insert can't change it or `created_by_kind` (beyond the spec: the reach
     rests on the creator).
  9. **Which writes are kill switches**: remove, cancel, suspend (`true`) and key revoke (allowed while frozen, the
     platform's reserve); the breaker counts remove, suspend and key revoke, not the cancel (A5 lists those three).
     Resume and a new key are refused while frozen.
  10. **Costs**: create 13, proposals 12, remove and cancel 11, suspend and the two key routes 10, the reads 5 (each
      within `PLATFORM_DB_LIMITS`' 12 through the hot DB, plus the announced keys' list read outside it; the route
      table's `cost` may now exceed 12 by that one read). A replay of an app that has left the reach is `not_found`.
  11. **A platform proposal written before 0033** (no wait; none exist) can never be announced: fail closed.
  12. **Words** of the refusals (plain, for a developer: "Your platform key can create apps only on its own scopes
      that Journear marked as a shared wallet", "The name reads like the name of another app on this scope" (after PR 157's review: it never quotes the other app), "A member of your
      organisation suspended this app in the partner portal: only a member can resume it", the Idempotency-Key
      messages) and the two new codes `idempotency_conflict` and `app_limit` (console-core `PLATFORM_ERROR_STATUS`).
- **Found in the spec** (its design not changed beyond the points above): (a) A7's earliest time on
  `guarded_changes` against `ledger-check`'s hold on that table (point 1; P10's `confirmed_*` columns meet the same);
  (b) A5's 10 proposals an hour against A8's 20 web addresses in a create (point 4); (c) A5's worked budget (create 8
  statements) leaves out the waits, the request's record and the announced keys' list (point 10); (d) A4.2's test
  "moves an app's scope between the plan read and the batch" can't be written as such: an app with its own User IDs
  never changes scope (0030's trigger), so the test gives the scope to another org instead; (e) A5 names no window
  for the waiting cap (point 4); (f) the P4 row's "staff proposals on a flagged scope or platform-created app waiting
  the minimum … (with P10)" is P10's (A15: "Built in P10"), not built here; (g) the admin Worker's announcement
  email still states the env's own delay and the waiver sentence for a platform proposal (P10 gives it the wait line
  and the Confirm link; P5 the words), so on a dev env the email says a minute where the change waits a day: the
  platform switch stays off until P10, as the gates say.
- **Left for later pieces**: the screens and emails (P5); the network's guide around these routes (P8); the owner's
  confirmation, the email's wait line and Confirm link, the `local*` guard and staff proposals' four eyes (P10).
- **After PR 157's review (2026-11-25)**, no Critical or High; each item fixed, with tests (`platform-ops.test.ts`
  "after PR 157's review", `migration-0033.test.ts`, console-core `names.test.ts`); all **to confirm (the Tech Lead)**:
  1. **M1, key churn.** Revoked publishable keys are kept, so creating and revoking them in a loop grew every key
     write's plan read (one JSON value of every key the app ever had, towards D1's 2 MB value limit, after which key
     writes would break for the console and staff too) and the view's read (6 027 rows with 3 000 revoked keys). Now:
     a per-org quota on key creation (20 a clock hour, 50 a UTC day, `platform:keys:hour`/`…:day`, the same windows
     and refund rule as the others); two indexes in 0033 (`app_keys_app_recent` for the view's 20 newest,
     `app_keys_app_revoked` for the writers); `planApp`'s keys (the console's and staff's key writes too, unchanged in
     behaviour) are only those unrevoked or in their grace at the write's time and the key it names, as three disjoint
     index seeks; `syncLegacyKey`'s sort kept off the newest-keys index. Pinned with 3 000 revoked keys: the view at most
     80 rows, the key writes 60, the plan read 20. **Open:** the console's own app read (`getApp`'s keys) still lists
     every key; it is the console's screen (P5 or a later tidy-up), not reachable by the platform.
  2. **L1**: a replayed cancel checks that the change's app is still in the reach (`not_found` after a deletion), as
     every replay does.
  3. **L2**: the look-alike refusal no longer quotes the other app's name (it can be outside the reach).
  4. **L3**: a quota is given back only when no ledger row with the write's request id exists (one direct D1 read on
     the failure path only, outside the hot-DB budget; if that read fails, nothing is given back), so a write that
     committed but whose answer was lost keeps its count. The quota is now taken through `Writer.beforeBatch`, after
     the plan read and every check, for the create, the proposals and the key create alike.
  5. **N1, chosen: the docs corrected, not a stronger database check.** The database can't tell a `local*` env from
     another, and the tests and local envs need short waits; holding 24 h in the database would need an env marker
     row every env must write. `security.md` now says exactly: the 24 h is the wait code records from the env; the
     database holds that it is at least 60 s and, from then on, that nothing comes into force before the recorded wait
     from the announcement and from the database's now.
  6. **N2**: `already_applied` to the platform names no ledger sequence ("This request was already applied: read the
     app to see its state"); the console's and staff's message is unchanged.
  7. **N4**: a replayed key create (and the create's `publishableKey`) returns that key by its id, whatever the view's
     newest 20 hold.
  8. **N7, fixed (a one-line fold)**: the look-alike key leaves out the Arabic tatweel (U+0640), at the end of a name
     too, and (after the second review) before the "rn"/"vv" folds, so "Acrـne" reads as "Acme" and "VـV" as "W"; a
     name of tatweels alone has an empty key, never compared.
  - **After the second review of these fixes**: nothing above Low; the tatweel moved before the folds (point 8), the
     docs now say `getApp` still lists every key (point 1's open point), and the simultaneous duplicate's quota is
     recorded below.
  9. **The flake** the reviewer saw once in five runs: ten runs of `migration-0033`, `platform-request` and
     `platform-keys` together passed every time; the tightest clock margin found in this branch's test helper (the
     in-force platform proposal's, 10 s against 0033's skew rules) is widened to about a minute.
  - **Recorded, not changed (open points, the reviewer's reasoning):**
    - **L4, the global breaker.** Three orgs each spending their 10 counted kill switches an hour (remove, suspend,
      key revoke) fill the platform's global 30 an hour and refuse every other org's platform kill switches for up to
      an hour. The console's, staff's and the self-revoke are unaffected. Possible fix: a small per-org floor through
      the global breaker (each org's first few always admitted). **Fixed by D935 (2026-11-26):** each org's first 5
      removals an hour pass the global count, and suspend and key revoke left the breaker.
    - **N3, fixed windows.** Clock-hour windows let about 4 creations through across an hour's boundary (2 just
      before, 2 just after); a sliding window would hold 2 in any 60 minutes.
    - **N5, the partner bit's holder.** A suspension staff set on bit 4 shows to the platform as `byOrganisation`;
      and the org's other platform key can resume a suspension key A set (the holder is "the platform", not a key).
    - **Two identical requests at the same moment** (after the second review of PR 157's fixes): both may take
      their quota units before either batch; the loser's `already_applied` isn't refunded, as the winner's ledger
      row exists, so the org spends two units for one write. Only the sender's own org pays; kept as accepted
      behaviour, to confirm. Possible fix: a per-attempt marker (the attempt's own id recorded with its units, so only
      the attempt whose batch committed keeps them).
    - **N6, remove's reach over others' proposals.** The platform's remove of a web address also cancels a waiting
      addition of the same address that a member or staff proposed (the writer closes every open `origin_add` of that
      address on the app).
- Address impact: **none.** No contract call, no key, path, address or existing ID changes: an app created here
  gets its own User IDs exactly as any new app on a marked scope does (D919).
- **Settled by the Tech Lead (2026-11-26)** (he answered "ok all" to the recommendations). Accepted as built: the limits (web addresses 20 an hour, 30 a UTC day and 30 waiting across the
  organisation; 10 platform-created apps per organisation; publishable keys 20 an hour and 50 a UTC day) and the rest
  of its "to confirm" list. **Still open:** the global breaker (30 destructive calls an hour across every
  organisation) can be filled by three organisations, which then blocks every network's remove, suspend and key
  revoke through the API: revisit before real money.

