### D931. An owner who is an on-chain owner of the scope confirms, with a fresh sign-in bound to exactly those web addresses, what the platform asked for, and it works at once; staff web addresses on a shared wallet need a second person too, else 24 h; the database lets nothing in early without a recorded confirmation
- Date 2026-11-25/26 · Status: **built** (the design is the spec's A15, A7, A11 and the Tech Lead's D914 and D917); every
  point under "Decided while building" and every "To confirm" point below was **settled by the Tech Lead on
  2026-11-26** (see the last item) · Relates to D89, D244, D912, D914, D917, D918,
  D924, D927, D929, D930 · Built: API `src/changes/confirm.ts`, `changes/{origins,lifecycle,admin,apps,views}.ts`,
  `guarded/config.ts`, `platform/{ops,activity}.ts`, `rpc/{console,admin}.ts`, migration 0034; console-core
  `origin-confirm.ts`, `layouts.ts` (`originConfirmDigest`, the `originRemove` link), `types.ts`, `audit-words.ts`,
  `platform-activity.ts`, the vectors; the console's `src/confirmations.ts`, `actions.ts` (kind `origin.confirm`),
  `writes.ts`, `index.ts`, `env.ts`, migration 0007; `packages/env` (`schema.ts`, `local-build.ts`); the CLI
  (`scripts/lib/admin-apps.ts`, `admin-sql.ts`); `scripts/lib/ledger-check.ts`, `scripts/ledger-check.ts`
- **What it does.**
  - **An owner's confirmation** (A15): a console `owner` of an active org who is an on-chain owner of the app's scope
    ticks web addresses of one request on one app (1 to 20, none ticked at first, no "confirm all") on the page the
    email's Confirm link opens, and signs in fresh (step-up kind `origin.confirm`, console migration 0007); the
    callback calls `ConsoleRpc.confirmOrigins`, which verifies the token itself (its nonce is the
    `hana-id/console-origin-confirm/v1` layout over the signer, env, org, app, scope and the sorted change ids with
    their web addresses; independent vectors), reads the scope's owners on chain uncached, reserves the token once and
    commits one batch: the `origin.confirmed` ledger row (the member and the step-up's `sub`), one
    `origin_confirmations` row per change, the changes' and their gate rows' `active_from` = now. The commit predicate
    holds every rule (the request, the reach, the state, the key in force, the switch on, the org not frozen, the app
    not deleted nor suspended by Journear); a cancel, revocation, switch-off, freeze, suspension or deletion landing
    between the read and the batch makes it write nothing. Anything the caller can't see answers one identical
    `not_found`. Nothing a platform key sends confirms (no route; the input can't name a platform actor).
  - **Four eyes on staff web addresses** (D917): one staff add to a platform-created app or to any app of a scope
    marked as shared (`AdminRpc.addOrigins`, `createApp`'s first web addresses) waits 24 h after its email with no
    waiver (`staff_origin_waits`, written by the proposal's `INSERT … SELECT`), unless a second person confirms it: an
    owner as above, or another staff member (`AdminRpc.confirmStaffOrigins`: another Access subject **and** another
    email, a reason of at least 20 characters). The proposer never confirms, nor an owner signed in with the proposing
    staffer's email (one person). Staff never confirm a platform proposal; expedite stays refused for every staff
    proposal; a web address a stolen key removed comes back only this way (no restore, A14).
  - **In the database** (migration 0034): `origin_confirmations` is the only record that lets `active_from` come
    before a recorded earliest time, and only to the confirmation's own time; its triggers hold who may confirm what,
    one per change, never replaced, fixed but for its notice, kept while its change exists; one token, one set. 0033's
    three earliest-time triggers are replaced under their names; six new triggers hold the staff waits. Bare D1 writes
    of every kind are refused in `migration-0034.test.ts`.
  - **The views and records**: `getApp`'s changes carry `requestId`, `secondPerson` and `confirmedAt`/`confirmedByKind`;
    the platform's view `confirmedAt` (never who); `ConsoleRpc.getConfirmation` the page's view; `AdminRpc.platformQueue`
    the 7 days of confirmed web addresses and the staff ones waiting for a second person; the console's audit row
    `origin.confirmed` with the step-up's id (the confirmation's evidence reference, beside the token's sha256).
  - **The notices** (`AdminRpc.confirmationNotices` → the admin Worker's email → `ackConfirmationNotice`, `system`
    only): one per confirmation, with one removal link per web address (`originRemove`, 7 days; the console's
    `/remove/:changeId#t=`, `ConsoleRpc.removalPreview` and `removeOriginByLink`, the `link` actor, single use, the
    token in the commit predicate).
  - **The `local*` guard** (A15, proposed there): the 24 h minimum's exception needs the name `local…`, `testnet` and a
    loopback http API URL (`isLocalTestEnv`, failing closed); the manifest schema refuses a `local*` env with anything
    else; the shared deploy wrapper refuses a config whose `ENV_NAME` is `local…`, one it can't read, and `--env`.
  - **`ledger-check`** (D929 point 2): each snapshot is judged against the checkout's schema at the level its database
    recorded, so a database with 0033 and not 0034 reads 0033's versions as they should be, and a snapshot across 0034
    reports the three as replaced (a replacement the checkout doesn't make is still `CHANGED`).
  - **The CLI** refuses `app:origins:add` on a platform-created app or a shared wallet, `app:create` with origins on a
    shared wallet (it creates the app there with none), and `app:changes:announce` of a four-eyes staff proposal.
  - **Keys' four eyes** (the task's "check what P2 built"): P2 built all of it (another console user, Google `sub` and
    email, and an owner since before the registration; D918, its tests listed there); nothing added.
- **Tests.** API `origin-confirm.test.ts` (in force at once with the ledger row, the confirmation rows, the token's hash
  and never the token, the console's and the platform's views; the token for another set, origin, app, org, scope, env,
  of the origin-add and key-confirm kinds, another person's, too old, with an email claim, all `forbidden`, nothing
  written; a refusal leaves it unused; a used one `token_used`; staff, system, link and platform actors refused; two
  requests, 21, repeats; another app's and another org's change answered as one that doesn't exist, word for word;
  before its email, cancelled, twice, a member's and a plain staff proposal; the key revoked, the switch off, the org
  frozen, Journear's suspension, the app deleted, each before and between the read and the batch; a cancel racing each
  way; the limits; the cost; the page's view; four eyes for staff (the wait, the ack's 24 h and no waiver, no expedite,
  the proposer by subject and by email, an owner twin, a second staffer, an owner, staff never on a platform proposal, a
  plain scope untouched, `createApp`'s marked scope without `no_session`, no restore); the notice, its ack and the
  removal link (preview, removal, single use, another's link, after 7 days); the queue's 7 days),
  `migration-0034.test.ts` (every row and object of before, the three replaced, the ledger's shape; every rule against
  bare writes; applied again; the triggers after the last migration), `migration-0033.test.ts` (`LATER` names the three),
  `platform-keys.test.ts`, `platform-ops.test.ts`, `platform-request.test.ts` (the `local*` guard's three conditions),
  `rpc-cas.test.ts` (the four new methods within their costs), console `confirmations.test.ts` (the page for an owner, a
  viewer and an owner who isn't on chain, the Confirm link's org, another org's 404, GETs changing nothing, the step-up
  through Google with its audit row and evidence, refusals before any sign-in, a demotion in the callback, CSRF, the
  removal link's preview, removal, single use and audit, a platform proposal end to end), `migration-0007.test.ts`,
  `migration-0005.test.ts` and `migrations.test.ts`, `privacy.test.ts`, `writes.test.ts`; console-core `layouts.test.ts`
  (the layout and the removal link against the independent vectors); `packages/env` (`build-id.test.ts`,
  `stamped-deploy.test.ts`, `endpoints.test.ts`, `origins.test.ts`: the guard); scripts `ledger-check.test.ts` (the hazard
  and its fix), `admin-apps.test.ts` (the CLI's refusals); admin `origin-confirm.test.ts`, `platform-notices.test.ts`,
  `test-spa/platform-screens.test.ts` (the emails, the confirmation's notice, the staff route and the queue's sections);
  console web `confirm.test.tsx` (the page, the removal page, the tab, the action page); e2e `owner-confirmation.spec.ts`
  (Chromium, Firefox, WebKit: the backend's create, the email to the owner with its Confirm link, the page, one address
  ticked, the fresh sign-in, the gate answering at once for it and not the other, the notice's removal link removing it,
  a viewer with no Confirm).
- **Decided while building, to confirm (the Tech Lead):**
  1. **The confirmation and the staff waits in tables of their own** (`origin_confirmations`, `staff_origin_waits`),
     not A7's `guarded_changes` columns (`confirmed_*`, `unconfirmed_active_from`, `second_person`,
     `confirmed_by_kind`, the removal link's): `ledger-check` holds that table's shape (D929 point 1). The confirmation
     row is the only thing that lets a web address in early, and only to its own time.
  2. **The sign-in's evidence**: the step-up token's sha256 (the key the API reserved it under) and the console action's
     id, never the token; the database also refuses a second confirmation request with the same token.
  3. **The database's clock** holds a confirmation and its notice as never back-dated (2 and 5 minutes' skew), not as
     "now" both ways: a later time only brings a web address in later. The insert trigger judges the proposing key by its
     revocation and expiry (by the database's clock); that it was in force is the code's check (by the API's clock).
  4. **Who confirms a staff web address under four eyes**: an owner (with the platform proposal's bar) or a second staff
     member (another Access subject and another email, a reason of at least 20 characters); never the proposer, and
     never an owner signed in with the proposer's email (one person); staff never confirm a platform proposal.
  5. **Answers**: one identical `not_found` for any change not on this app of this org (another org's, another app's,
     none); `not_pending` for one the caller can see but can't confirm (a member's, a plain staff one, not announced,
     cancelled, in force, confirmed); `bad_request` for two requests; `conflict` for the key, the switch or Journear's
     suspension; `forbidden` for a frozen org or the proposer.
  6. **Limits**: 20 confirmations a clock hour per member (or staffer) and 40 per org, every attempt counted before
     anything is read, failing closed (the web address still comes in after its 24 h).
  7. **A partner's own suspension (bit 4) doesn't stop a confirmation**; Journear's bits 1 and 2 do.
  8. **No version bump** on a confirmation (an owner's step-up in flight survives it, as an ack and an expedite do).
  9. **The removal page's details** come from a `POST` preview with the token in the body (a GET carries no token, as
     the cancel page); the confirmer is named by email only while a member of the org, staff as "Journear staff".
  10. **Staff proposals written before 0034** stay plain (no wait, no four eyes): none exist on a shared wallet's
      platform app, and fail-open there would need a backfill.
  11. **A scope `createApp` marks as shared** gives its first web addresses no `no_session` waiver (four eyes).
  12. **The CLI** no longer adds web addresses on a platform-created app or a shared wallet, nor announces a four-eyes
      staff proposal, and creates an app on a shared wallet with none (it has no second person and no wait).
  13. **The `local*` guard's three conditions** (the name, `testnet`, a loopback http API URL) in the API, the manifest
      rule, and the deploy wrapper's refusal (a config with `ENV_NAME` `local…`, one it can't read, `--env`); a Worker
      whose config names no env (console-auth, files) isn't refused.
  14. **`ledger-check` at the database's level**: the reference schema is computed up to the latest migration the
      database recorded (`levelOf`), and a trigger a later migration replaces reads "Replaced by a later migration"
      only when both sides are the checkout's own versions at their levels.
  15. **The page tells a staff proposer** who opens it as an owner that a second person must confirm
      (`sameAsProposer`), so they aren't sent to a sign-in that the API would refuse.
  16. **The emails' words**: the platform request's wait line "They start working no sooner than {date}, at least 24
      hours after this email, or sooner if an owner of your organisation confirms them, unless someone cancels them." and
      its **Check and confirm in the partner portal** link ("That link only opens the partner portal … Opening the link
      alone changes nothing."); the staff request's subject "New web address(es) added by Journear staff for {app}" and
      "or sooner if a second person confirms them … another Journear staff member, or an owner of your organisation in
      the partner portal"; the confirmation's notice "Web address(es) confirmed for {app}", "{who} confirmed {web
      address} for {app}. It works there now. If this wasn’t meant to happen, remove it here: it stops at once.", one
      "Remove {web address}" link each, "works for 7 days".
  17. **Owners** are the console's members with role `owner`, not disabled, read once per run per org (as the key
      notices); an org the console doesn't know has none (its emails still go to the alias and the contacts).
  18. **Staff are named by their Access subject** in the emails (the change notice's "Proposed by" row already does);
      `ConfirmationNotice` carries no staff email, so a staff confirmer reads "Journear staff" in the sentence.
  19. **The confirmation's notice runs second** in the notice run (after the change notices): those web addresses
      already work.
  20. **The staff Confirm acts on one request on one app** (the rows already emailed together), not one web address:
      one confirmation, one notice.
  21. **The staff screen's route** `POST /api/platform/confirm-staff-origins` (the Access identity as the actor, any other
      body field dropped).
- **Found in the spec** (its design not changed beyond the points above): (a) A7's `guarded_changes` columns and
  triggers for the confirmation, `unconfirmed_active_from` and `second_person` can't be built as written while
  `ledger-check` holds that table's shape (point 1; D929 found the same for P4); (b) A15's batch has four statements,
  not three (the confirmation rows); (c) A7's `guarded_changes_confirm_rule` compares `confirmed_by` with
  `proposed_by` only, which leaves an owner with the proposing staffer's email (point 4) and a second staffer with
  the same email (D917) through: both are held; (d) A15's "the proposing key is still in force" can only be judged by
  revocation and expiry in a trigger (point 3); (e) A11's removal page "who confirmed it and when" needs the token to
  read anything, so it is a `POST` preview (point 9); (f) the spec's P10 row puts the `local*` guard's manifest rule and
  deploy refusal under "to confirm" (A15): built as proposed (point 13); (g) the P4 row's staff proposals "with no
  waiver … through AdminRpc and the CLI": the CLI can't hold four eyes, so it refuses (point 12); (h) D929's point 2
  (`ledger-check` reading a replaced trigger as changed) is real: the test shows the hazard against the final schema
  and its fix (point 14).
- **Residual risks**: the accepted risk of A15 (one owner's Google account taken over, together with a stolen platform
  key, puts an attacker's web address in force at once; bounded by the notice, the removal link, the queue and the off
  switches); the on-chain owner is read seconds before the batch, not inside it; the console's role check is the
  console's (a compromised console server could skip it, not the on-chain owner or the token); one person with two
  separate identities (two Google accounts both on-chain owners, or two staff identities with two emails); an org's
  members can use up its 40 confirmations an hour (the web addresses still come in after 24 h); a writer with full D1
  write access can write a ledger row and a confirmation row together; on a production env a confirmation is faster
  than adding a web address by hand (A15's open point, unchanged).
- Address impact: **none.** Off-chain records of when a web address may use an app; no contract call, no key, path or
  address derivation, no ID changes.
- **After PR 159's review (2026-11-26)**, nothing above Low; each item fixed, with tests:
  1. **L1, a scope marked while a staff web address waits.** One proposed while the scope was plain had no wait of its
     own (and could be a `no_session` waiver candidate), so marking the scope left it on the plain path (in force 61 s
     later, no second person). `AdminRpc.setScopeAppUserIds` now refuses (`conflict`: "cancel them, or wait until they
     work") while any app of the scope has a staff `origin_add` not in force, in its plan read and its commit predicate,
     and 0034's trigger `scopes_app_user_ids_no_waiting_staff_origin` refuses a bare mark (as 0026's do). Tests: both
     sequences, the race, the bare write.
  2. **L2, the API before 0034.** Every cancel's plan read now joins 0034's tables, so an API deployed first would break
     cancels while announced web addresses still came in. The API's and the console's `deploy` scripts first run
     `packages/env/src/check-migrations.ts`, which refuses unless the remote D1 recorded the latest migration the code
     reads (0034, console 0007; a test holds each to its folder), failing closed when it can't tell. The reads were not
     made to tolerate a missing table.
  3. **The deploy wrapper and command-line vars.** It refused `--var`/`--define` of `ENV_NAME`, `NETWORK` or `API_URL`
     (`--var=`, repeated flags' values, any case), read an absolute `--config` where it is, and refused a config it
     can't read (TOML included). That was not enough: the second review showed four ways past it (`--secrets-file`,
     `--cwd`, wrangler's discovery order and parent directories, the `.wrangler/deploy/config.json` redirect) and the
     migration check reading a different config from the deploy; see item 1 below for what holds now. A raw `wrangler
     deploy` outside the wrapper is not covered (`security.md` says so).
  4. **Staff confirmations' limits** are staff buckets (20 per staffer, 100 across staff), never the org's 40.
  5. **Removal links from the first send.** The notice step arms the links (`AdminRpc.armConfirmationLinks`: written
     once, exactly 7 days) before its first send, so a delivered link works while another
     recipient keeps refusing; a refused run is noted (`noteConfirmationNoticeFailure`), offered again 5 minutes more
     after each failure (at most an hour), recipients already accepted aren't sent it again by the isolate, and the
     notice is left after 24 runs (about a day), logged `notice_stuck`. The table gained `links_at`,
     `notice_failures`, `notice_failed_at` (0034 was applied nowhere).
  6. **`notice_at` bounded** both ways by the database's clock (5 minutes back, 2 ahead), and the API writes it from that
     clock; `links_at` is never back-dated, and is written and judged (the link's 7 days) by the API's own clock, as every
     other expiry of the API (the e2e lane, whose clock runs ahead of SQLite's, showed why they must not be mixed).
  7. **The rollback** in `operations.md` now says an older API's staff `addOrigins` and `createApp` with web addresses
     on a shared wallet or a platform-created app are refused by 0034's triggers (fail closed).
  8. **The confirmation and second-person emails name staff as "Journear staff"** ("A Journear staff member added them …
     a second Journear staff member did"; "Proposed by: Journear staff"), never an Access id; the ledger and the admin
     portal keep who. Other partner emails still carry a staff proposer's Access subject (`changePending`'s "Proposed
     by: Journear staff (<Access sub>)", the platform key emails' `byWords`), as D704 decided (corrected after the
     second review). The email screenshots were taken again.
  To confirm (the Tech Lead), added to the list above: (a) the refusal's words and that a waiting staff web address
  blocks the mark rather than being moved onto four eyes; (b) the migration check on the console's deploy too; (c) the
  staff limits' figures; (d) the notice's retry bound (24 runs, about a day); (e) "A second Journear staff member" in
  the emails; (f) four eyes' "a different person" relies on `personEmailKey` (lower case, dots and `+tags` removed; no
  domain aliases or Unicode folding) and on the Access policy listing distinct people (unchanged in code).
- **After PR 159's second review (2026-11-26)**, nothing above Low; each item fixed, with tests:
  1. **L-a, the deploy wrapper resolves one config and deploys exactly it.** Its arguments are an allowlist: one
     `-c`/`--config <file>`, `--dry-run`, and the deploy script's `--require-migrations <binding>:<file>`; anything else
     is refused (`--var`, `--define`, `--env`, `--cwd`, `--secrets-file`, `--script`, a positional entry, a second
     `-c`). Without `-c` it takes the first of `wrangler.json`, `wrangler.jsonc`, `wrangler.toml` in the current
     directory (wrangler's order; it doesn't walk up), refuses a `local*` one or one it can't read as JSON, and runs
     `wrangler deploy -c <that file, absolute>`, so wrangler neither looks in a parent directory nor follows a
     `.wrangler/deploy/config.json` redirect. The migration check is now inside the wrapper, on that same config
     (`check-migrations.ts` removed; the API's and the console's `deploy` scripts pass `--require-migrations`), so `pnpm
     run deploy -c other.jsonc` checks and deploys `other.jsonc`. Still not covered: a raw `wrangler deploy`, and the
     process environment wrangler reads (`CLOUDFLARE_*`, `WRANGLER_*`: the account, not the config).
  2. **L-b, a replacing insert into `scopes`.** `INSERT OR REPLACE` (or an upsert) with `app_user_ids = 1` passed the
     update trigger. 0034 adds `scopes_app_user_ids_insert_rules` (BEFORE INSERT, when the new row is marked): the same
     waiting-staff-web-address check, and 0027's `scopes_app_user_ids_no_policy` rule (no app of the scope with an
     auto-approve policy in force, waiting or proposed), which had the same gap since 0027; both small (a new scope has
     no apps, so its first insert is unaffected). `ledger-check` in step (a new trigger, no table changed).
  3. **L-c, abandoned notices.** Every failed run counts (owners unreadable, the email not rendered, the arming
     refused, a send refused), so each backs off and none can head the page forever; `confirmationNotices` returns
     `stuck` (confirmations of the last 7 days left after 24 failures), logged `notice_stuck` (error) on every run while
     any is left; the Platform queue's "Confirmed in the last 7 days" shows each one's notice (Organisation told, Email
     retrying with its count, Not told); `operations.md` has a `notice_stuck` runbook (a log line, not a watchdog alert,
     so not in `packages/playbooks`).
  4. **L-d, the docs' claim about staff ids** narrowed (item 8 above, `api.md`); the admin form for a second staff
     member's reason says the organisation's members can read it.
  5. **Deleted apps** no longer hold back a scope's mark (`SCOPE_HAS_WAITING_STAFF_ORIGIN` and both triggers skip
     `deleted_at` apps, as 0026's rules do).
  6. **Stale wording** in `api.md` and the notice step's comments (arm, send, ack `{requestId}`) fixed.
  7. **`links_at` stays on the API's clock**: the link's end is compared on it, and writing the start from D1's clock
     would judge one link on two clocks again (what the e2e lane showed). The skew assumption (a Worker's clock not more
     than 5 minutes behind D1's; behind by more fails closed) is in `security.md`.
  To confirm (the Tech Lead): (g) whether to drop the staff Access id from every partner email, overturning D704 (today
  only the confirmation and second-person emails omit it); (h) that `origin.confirmed`'s `detail.reason` (a second
  staff member's free text) is shown to partners in the partner portal's audit (the form now warns; the alternative is
  leaving it out of the partner view); (i) the `notice_stuck` runbook's step "tell the owners yourself".
- **After PR 159's third review (2026-11-26)**, one Medium, two Low, four notes; each fixed, with tests:
  1. **M1, a long outage abandoned notices.** The 24-failure cap (about 17.5 hours after the first failure) is replaced
     by a time limit: a notice is retried, 5 minutes more after each failure and at most an hour apart, until 7 days
     after its confirmation (`CONFIRM_NOTICE_RETRY_MS`, the removal link's life and the queue's window; at most about
     170 tries; a run reads at most 50 notices). `stuck` and `notice_stuck` now mean "still retrying after 24
     failures"; `notSent` and `notice_not_sent` (logged on every run for 7 days) a notice whose 7 days ended unsent.
     The queue shows "Email retrying, failed n times" until the 7 days end, then "Not told", kept 7 days more. The
     +1-only trigger is kept. The runbook says what staff do while it retries and after. Tests: 72 hourly failures
     then sent; failing past 7 days stops, counted as not sent, gone from the queue 7 days later.
  2. **L1, renaming a scope row.** `UPDATE OR REPLACE scopes SET scope_id = …` (or the marked row deleted, then a
     plain one renamed) passed every mark rule. 0034 adds `scopes_id_fixed` and `scopes_no_delete_with_apps`. Checked
     first: no code, CLI or e2e lane renames or deletes a scope row (scopes are only inserted, and updated in other
     columns); one test fixture (`shared-scope.test.ts`, the drift check for a missing scope row, "only possible with
     the backstops gone") deletes a scope with an app, and now drops that trigger for its bare write and puts it back.
     `migration-0026`'s delete of a scope without apps still passes.
  3. **L2, the guard read the config differently from wrangler.** It now refuses a config with an `env` section, and
     a `__proto__`, `constructor` or `prototype` key at any depth; refuses `CLOUDFLARE_ENV` (which picks the config's
     env section, not just the account: corrected from the second review's wording) and `WRANGLER_CI_OVERRIDE_NAME`
     (the Worker's name) in its environment or in a `.env`/`.env.*` file in the app's or the config's directory; and
     runs wrangler, and the migration check's wrangler, with both removed. Wrangler 4.151.1 has no switch to skip its
     `.env` loading (`--env-file` only replaces the files it reads), so the files are checked instead. Proved with
     local `wrangler deploy --dry-run`. The guard is described as what it is: against an operator's accident, not
     against someone who can edit the deploy machine.
  4. **Notes.** N1: the runbook no longer says every stuck notice's links work (not when it failed before the arming).
     N2: `--dry-run` still runs the remote migration check (credentials, a remote read, wrangler's `d1_migrations`),
     said where `--dry-run` is listed. N3: the migration check fails closed when the required file isn't in the
     config's `migrations_dir`. N4: the stale pass-through descriptions (`operations.md`, the API's and the email
     issuer's READMEs, `stamped-deploy.ts`) describe the checks.
  To confirm (the Tech Lead): (j) the 7-day retry window, and "Not told" kept 7 days more in the queue; (k) refusing
  `CLOUDFLARE_ENV` and `WRANGLER_CI_OVERRIDE_NAME` outright (an operator who sets them for another project must unset
  them to deploy).
- **Settled by the Tech Lead (2026-11-26).** The P10 screenshots are approved, and the recommendations on the open
  points accepted: (g) the staff member's Access id **stays** in the older partner emails (`changePending`'s "Proposed
  by", the platform key emails' `byWords`): D704 is kept, and only the confirmation and second-person emails say
  "Journear staff" alone; (h) a second staff member's typed reason **stays visible** to the organisation's members in
  the partner portal's audit (the admin form keeps its warning); every other point on D931's "To confirm" lists (the
  first build's, and a–f, i–k after the reviews) is **accepted as built**. With PR 158 merged, the console's tab and
  its page's heading read "Web addresses (origins)" (D930); P10's screens, tests and guides that name the tab (the
  confirmation page's back link and its sign-in note, the fresh sign-in's "when it takes effect" line) use that name,
  and all other wording stays the plain "web address".

