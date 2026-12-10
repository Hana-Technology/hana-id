### D916. The ledger can hold and show a `platform` actor: `app_changes` and `guarded_changes` rebuilt once with their kinds as triggers, `security_events` with three more kinds, the views' words, and `ledger-check` for the deploy
- Date 2026-11-25 · Status: **built** (the design is the Tech Lead's D913 and the spec's A7; the points marked "to
  confirm (the Tech Lead)" below were decided while building); the platform-key words of the change notice and the
  console's Audit, the term "platform key" and the two shared-wallet alert titles **confirmed by the Tech Lead
  2026-11-26** ("ok": D928), the rest still to confirm (D928's list) · Relates to D90, D704, D894, D913 · Built: migration
  0027, the views, `ledger-check`
- **What it does.** Nothing can act as `platform` yet; after this piece the ledger and the views can hold and show it.
  - **Migration 0027** (`apps/api/migrations/0027_platform_actor.sql`), as A7 orders it: `app_changes_new` and
    `guarded_changes_new` with every column in order, the kind CHECK left off each; a copy with explicit column lists,
    `seq` copied as it is; the old tables dropped (no foreign key or other table's trigger reads them, and a DROP TABLE
    fires no trigger) and the new ones renamed; then every index and trigger of 0006, word for word, and the kind
    triggers: `app_changes_actor_kind` (`member`, `hana`, `system`, `link`, `platform`) and
    `guarded_changes_proposer_kind` (`member`, `hana`, `system`, `platform`). The next kind is a DROP TRIGGER and
    CREATE TRIGGER, never another rebuild. `security_events` gains `platform_quota`, `platform_auth_failures` and
    `link_lookup_volume`, its CHECK widened by a rebuild as 0018 to 0025 did. It reads nothing P0's 0026 adds, so the
    two apply in either order.
  - **console-core**: `ACTOR_KINDS` and `PROPOSER_KINDS` gain `platform`; the three event kinds get titles ("Platform
    key: a limit was reached", "Platform key: many failed requests in a minute", "Many look-ups of one person across
    apps"). The RPC `actor` union is unchanged, so `ConsoleRpc` and `AdminRpc` refuse a `platform` actor at their input
    check until P3 and P4 add it.
  - **Words.** The change notice's "Proposed by": "your platform key (pkc_…)" (since the review: "the organisation's
    platform key (pkc_…)", F7 below). The "Changed by" rows and the feed digests' "By": "a platform key (pkc_…)" (the
    same since the review). The console's Audit: "your platform key pkc_…"; a waiting change: "Requested
    by your platform key pkc_…". The admin SPA: "Platform key". Each list is exhaustive over the kinds, so a later kind
    can't reach a page or an email unnamed; a kind a newer API wrote reads as itself.
  - **`ledger-check`** (`scripts/ledger-check.ts`): the deploy step's before-and-after comparison (A7, M9). Every row of
    the three tables is read in its key's order through `wrangler d1 execute --json` and hashed locally: per table the
    row count, `max(seq)` and a SHA-256 over every row; per row a hash of all columns and of the columns no job writes.
    Indexes and triggers are compared by their SQL. Snapshots hold no row and go to `.secrets/<env>/` (0600). The deploy
    steps are in `docs/operations.md` "Ledger rebuild (hot-DB migration 0027, D916)": not during the monthly retention
    job, the Time Travel bookmark, the snapshot, the migration, the comparison (a rollback to the bookmark on any loss),
    then the API, then the admin and console Workers.
- **Tests.** `apps/api/test/migration-0027.test.ts`: on a database holding every app change kind by every actor of
  before, every guarded change kind, status and proposer, with and without waivers and cancel link hashes, every
  security event kind, a `seq` gap left by a purged row and a `seq` far above the rest: every row back unchanged and in
  order, `max(seq)` kept and the next row after it; every column; every index and trigger by its SQL, only the three
  kind triggers new; each table's SQL the old one less the moved CHECK; the trigger lists equal to `ACTOR_KINDS` and
  `PROPOSER_KINDS`; `platform` taken, unknown kinds (case, spaces, empty, NULL, `link` as a proposer) refused;
  append-only, 60 months, the unique request id, JSON, every `guarded_changes` rule and the event kinds kept. Each of
  six broken copies of the migration (an index dropped, `seq` not copied, the 60-month rule changed, a kind left out,
  the update trigger on another column, a row skipped) fails it. `scripts/test/ledger-check.test.ts`: the real
  migration `identical`; seven broken copies `roll_back`; the jobs' writes in between `kept`; a lifecycle write can't
  hide a fixed column's change; paging changes no hash; no snapshot holds a row's value. Views: the notice, "Changed by"
  and the digests for each kind (`apps/admin/test/email.test.ts`), the console's Audit and waiting change for each
  kind (`apps/console/web/test/ux.test.tsx`), the console's `audit_log` CHECK against its own list.
- **Decided while building, to confirm (the Tech Lead):**
  1. **An update trigger as well.** A7 names only `BEFORE INSERT` triggers, saying an insert is the only write the
     ledger allows. That holds for `app_changes`, not for `guarded_changes`, whose lifecycle columns are updated: its
     old column CHECK also refused an update of `proposed_by_kind`. So 0027 adds
     `guarded_changes_proposer_kind_update` (`BEFORE UPDATE OF proposed_by_kind`, the same list) to keep that refusal.
  2. **`security_events` keeps a CHECK**, widened by a rebuild as 0018 to 0025 did (A7's words for it), not a trigger:
     the table is updated too (`notified_at`), and a CHECK holds updates without a second trigger.
  3. **The console's `audit_log` keeps its own list** (`AUDIT_LOG_ACTOR_KINDS`, the four kinds of before). `ACTOR_KINDS`
     was also the list a test holds that table's CHECK to; the console never records a `platform` row (the platform
     acts only through the API), so its D1 isn't rebuilt. Console rows' views use the console list, app changes' views
     `ACTOR_KINDS`. The staff audit filter keeps `ACTOR_KINDS`, so an export can be filtered to the platform's rows.
  4. **The key's id, not its label, for now.** A6 and A11 name the actor by the key's label ("your platform key
     "{label}" ({pkc_…})"); labels live in `platform_keys`, which P2 adds. Until then every view names the key by its
     `pkc_…` id; P2 or P5 adds the label.
  5. **"Changed by" for an emailed link** now says "an emailed link" (it fell through to "the system" before; no
     notice with that row has a `link` actor today).
  6. **What `ledger-check` calls a rollback.** A7 says any difference is a rollback. The API and the admin Worker keep
     running while the migration applies, so between the two snapshots a notice can be acknowledged (a guarded
     change's lifecycle columns), an event emailed (`notified_at`) and ledger rows added. The check rolls back on a
     row lost, a column no job writes changed (any column of an `app_changes` row), a new ledger row at or below the old
     `max(seq)`, or an index or trigger missing or changed; rows written since and lifecycle-only updates are reported
     (how many, the first keys) as `kept`. The deploy steps keep it away from the monthly retention job, whose
     deletions would read as lost rows.
  7. **Wording** of the three event titles and of "your platform key" / "a platform key" / "Platform key" (plain words,
     to be read again with P5's screens).
- **Found in A7 while building** (the spec's design not changed): (a) point 1 above; (b) point 6 above; (c) `ACTOR_KINDS`
  is also the console's `audit_log` list (point 3); (d) D1 refuses `PRAGMA integrity_check` (`SQLITE_AUTH`), so the
  migration test runs `PRAGMA quick_check` and `foreign_key_check` and checks the kind rules itself; (e) a renamed
  table's SQL in `sqlite_schema` quotes its name (`CREATE TABLE "app_changes"`), so "every table the same SQL" can only
  mean the same SQL less the moved CHECK, which is what the test checks. Not built here, as the P1 row leaves them to
  later pieces: the console's `pending_actions` rebuild (P2), playbooks for the new event kinds (P5), and the change
  notice's waiver sentence, which a platform proposal never qualifies for (P5's one email per request).
- **Merging beside P0**: 0026 must not rebuild `security_events` (0027's copy would refuse a kind 0027 doesn't list);
  the migration tests that list every migration file (0003's, 0006's) gain 0026 and 0027 from the two branches, a
  plain text merge. (It didn't rebuild it; its trigger on `scopes` did need handling: "After P0 merged" below.)
- **After PR 143's review** (2026-11-25; the review found the migration, the code and the views sound, and the
  deploy's safety net not):
  - **F1, `compare` passed a damaged rebuild as "kept".** Any difference in a job-written column passed. Now each
    row's job-written columns are recorded as their state (NULL or a short hash; `status` itself), and only the
    jobs' own moves pass (`lifecycleProblem`, `scripts/lib/ledger-check.ts`: an ack sets `notified_at` with
    `active_from`, and `waiver`, `cancel_token_hash`; expedite changes `active_from` with `expedited_by` and
    `expedite_reason`; activation pending → active with `activated_recorded_at`; an end active or pending → ended with
    `ended_at`; a cancel pending → cancelled with `cancelled_at` and `cancelled_by`; an event's `notified_at` NULL →
    set); anything else is `MOVED WRONG`, a rollback. `active_from` "earlier" can't be checked without its value, so
    the rule is "changed only together with an expedite". And the copy now checks itself inside the migration: before
    each DROP, a `ledger_copy_check` row with `CHECK (ok = 1)` takes "the old table EXCEPT the copy, and the copy EXCEPT
    the old table, are both empty, with equal counts", so a damaged copy aborts the whole file whatever the API does.
    Tests: seven damaged copies abort it with the old tables, rows, triggers and `d1_migrations` untouched; seven
    job-column damages come back `roll_back` from `ledger-check` with that check switched off; every real job move,
    and several in a row, comes back `kept`. A bug found on the way: `hex(NULL)` is '', so a cleared cancel-link hash
    read like an empty one; NULL blobs are now read as NULL.
  - **F2, the deploy steps.** Snapshot, then the bookmark, then the migration at once (the bookmark first made a
    post-restore compare say ROLL BACK again). The rollback now has the export first, the restore, the admin feed's
    cursor at once (`ledger-check <env> feed-cursor --remote --before <snapshot> [--yes]`: lowers `ops.state`
    `feed.app_changes.seq` and its `.init` to the snapshot's `max(seq)`, never above the restored one, never raises
    it; a repeat digest rather than a gap), the check (`not applied`), then "Re-run afterwards". The cursor step is
    also added to "Restoring a D1 database (Time Travel)" for any restore. Time Travel has never been rehearsed (D152),
    so the rehearsal is a required step 1 with a restore drill on the scratch copy.
  - **F3**: the comparison reads the three tables' own SQL and expects exactly the old SQL less the moved CHECK (the
    0027 test's normalisation); a dropped CHECK, `json_valid`, NOT NULL or new kind is a rollback.
  - **F4**: rows are read with `apiPrivateD1Execute` (REST API remotely, a 0600 file and wrangler's log off locally),
    not `d1Execute`, so no row reaches `~/.wrangler/logs`; a test holds the script to it.
  - **F5**: `--d1-name <rehearsal database>` (a name containing "rehearsal", none naming production, remote only); a
    mainnet env refused; the rehearsal step in `docs/operations.md`.
  - **F6**: `app_changes_no_replace` refuses an insert with a request id or `seq` already recorded, so `INSERT OR
    REPLACE` can't rewrite a ledger row (its delete fires no trigger). `guarded_changes` and `security_events` are left
    as they are: no append-only rule applies to them (an UPDATE may already change any column), and every write to
    `security_events` is `INSERT OR IGNORE` on its id (a trigger that aborts would break those; one that ignores would
    turn a plain duplicate insert silent). Nothing writes the ledger with OR REPLACE, OR IGNORE or ON CONFLICT.
  - **F7**: the change notice goes to the security alias and the org's contacts as one message, so it says "the
    organisation's platform key (pkc_…)"; "Changed by" and the digests say the same. The console keeps "your platform
    key" (its readers are the org's members). The admin's audit "Done by" filter offers "Platform key"; the staff
    audit filter's schema takes it (tests).
  - **Noted, not built**: P0 (PR 145) asks for a `shared_wallet_policy` event kind, as its drift finding reuses the
    generic "App setting in force without a notice". The kind list 0027 widens is where it would go, with its title in
    `SECURITY_EVENT_TITLES`; the coordinator will have it added once P0 is on `next` (built then: "After P0 merged"
    below).
  - **To confirm (the Tech Lead)**: the job-move rules above (they are the code's writers as read on 2026-11-25; a new
    writer of a lifecycle column must be added to them); the feed cursor going back to the snapshot (a repeated digest
    after a rollback rather than a missed one).
- **After P0 (PR 145, D915) merged into `next`** (2026-11-25):
  - **0026's trigger re-created.** `scopes_app_user_ids_no_policy` (on `scopes`) reads `guarded_changes`, and SQLite
    checks every trigger on a rename, so 0027 failed after 0026. 0027 now drops it before the DROP TABLE and creates it
    again after the renames, word for word as 0026 has it. Asked of `sqlite_schema` in the test (not read from the
    files): it is the only trigger or view outside the three tables that names them. Tests: every trigger and view in
    the whole schema the same by its SQL after 0027 (only 0027's four new); the re-created trigger still refuses the
    mark while an app has a policy proposed, and the mark stays one way; 0026's own test re-checks its rules after 0027.
    `ledger-check` compares that trigger too (any trigger whose body names the tables), with broken re-creations
    coming back roll back. The header no longer says no other trigger reads the tables, nor that 0026 adds
    `apps.partner_bit_by` (P4's).
  - **D915's drift findings get their own kinds**, in the list 0027 widens anyway: `shared_wallet_policy`, titled
    "Auto-approve found on an app that shares a wallet", and `shared_scope_unmarked`, titled "A shared wallet’s mark was
    removed by hand", each with a playbook (`shared-wallet-policy`, `shared-scope-unmarked`) mapped in the admin's
    security screen. The drift check writes them once 0027 is there (it reads `security_events`' SQL once per run that
    has such a finding) and `drift` events before, since an `INSERT OR IGNORE` of a kind the CHECK refuses would drop
    the finding silently; a finding recorded under either kind isn't recorded again. Tests in `shared-scope.test.ts`,
    including a D1 at 0026 that then gets 0027.
  - **To confirm (the Tech Lead):** the two titles' words.
- Address impact: **none.** Nothing touches the contract, a key, a path or an address derivation: a D1 table rebuild,
  views and words, and an ops script.
- Note 2026-11-26 (D928): **confirmed by the Tech Lead** ("ok", PR 143's screenshots): the change notice's "Proposed
  by" row, "the organisation's platform key (pkc_…)" (F7); the console Audit's "your platform key pkc_…"; the term
  "platform key", kept although it isn't the plainest (point 7, in part); the two titles "Auto-approve found on an app
  that shares a wallet" and "A shared wallet’s mark was removed by hand" ("After P0 merged"). Told to the Tech Lead,
  not a decision: the notice's waiver sentence is untrue for a platform proposal and is corrected in P5, as "Found in
  A7" already says. **Still to confirm**: points 1 to 6, the rest of point 7's words, the job-move rules and the feed
  cursor (D928's list).

