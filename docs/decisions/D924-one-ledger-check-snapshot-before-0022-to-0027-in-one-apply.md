### D924. One `ledger-check` snapshot before 0022 to 0027 in one apply; `gen` never drops the usage ledger silently; the NEAR relay's D793 values back on `next`; the runbooks brought to what `next` deploys; tests that failed under load

- **Date:** 2026-11-25 · **Status:** built on `fix/deploy-readiness`; each choice below **to confirm (the Tech Lead)**;
  nothing deployed.
- **Found 1, `ledger-check` (D916).** sandbox-dev's D1 is at 0021, so the deploy applies 0022 to 0027 in one
  `wrangler d1 migrations apply`. `compare` expected the after-SQL of `security_events` from a snapshot taken at 0025
  or later (it looked for `'label_live')`), so a snapshot at 0021 gave `ROLL BACK` with nothing wrong (reproduced on the
  real migrations). The rehearsal would have stopped the deploy; without it, a needless Time Travel restore. **Fixed:**
  `compare` reads each snapshot's level from `security_events`' kind list and expects the before-SQL with exactly the
  kinds the migrations in between add (`SECURITY_EVENT_KIND_STEPS`: 0022, 0023, 0024, 0025, 0027; 0026 leaves the
  table alone), and `app_changes` and `guarded_changes` unchanged until 0027; a list at no known level, a level going
  backwards, or 0027's kinds without its triggers is a rollback. The CLI also holds every index and trigger that
  appears between the snapshots to this checkout's migrations, word for word (a fresh SQLite built from
  `apps/api/migrations`), and, once 0027 is in, requires every one they create: 0026's `scopes_app_user_ids_no_policy`
  is in neither snapshot when the first is at 0021. Tests on the real migration files: the step list is what every file
  after 0021 does (a new rebuild of `security_events`, for example in P2 or later, fails the test until its step is
  added), 0022 to 0026 write no row of the three tables, every starting level 0021 to 0026 comes back `identical`, every
  damaged copy of 0027 is still a rollback from 0021, a row lost or changed by a migration in between is a rollback, the
  jobs' moves while the migrations apply are `kept`, 0022 to 0026 alone are "not applied". Option (b) of the
  preparation (0022 to 0026 from an older checkout first) is not needed. **To confirm:** the reference check against
  the checkout's migrations (stricter than before: an index or trigger nobody's migration creates is now a rollback).
- **Found 2, `gen` and the rehearsal.** The runbook's rehearsal (`gen <env> --d1-name <rehearsal> …`, then
  `gen <env> --d1-id <id>`) wrote the API's config with `usage capture: off`: the Hyperdrive id was kept only for a file
  on the same database name (reproduced). **Fixed:** the id is kept for the same Worker on the env's own database or a
  rehearsal copy of it, both ways; and `gen` refuses, writing nothing, an env with a `usage` block when no id is known,
  unless given `--usage-hyperdrive-id off` (`local*` envs excepted). **To confirm:** the refusal (a fresh checkout's
  `gen sandbox-dev` now needs the id or `off`).
- **Found 3, the NEAR relay limits (D793).** Still the judging-week values on `next`. **Done:** D793's put-back, exactly
  as it records it ("the relay's four values to 1, 5, 200 and 2"): `appDailyBudgetNear` 1, `dailyBudgetNear` 5,
  `activationsPerAppPerDay` 200, `lowBalanceNear` 2; nothing else. The relay account then needs 10 NEAR. For the stamps
  site: at 1 NEAR an app's day covers about 120 new users writing five messages each, so a busy day ends with its relays
  refused (`app_budget_exhausted`) until 00:00 UTC. The test that pinned the judging values now pins these and their
  relationships; the partner guide's table and the runbook's figures follow.
- **Found 4 to 8, the runbooks.** `go-live-after-freeze.md` phase 2 listed 0022 to 0024 (0025 optional) and the ledger's
  0009 and 0010, said console 0004 could stay unapplied (then `deploy-check --d1` fails) and had no rehearsal or
  comparison for 0027; nothing connected the monthly retention job (from the 1st at 01:00 UTC, in the deployed admin
  Worker, needing Neon) with a deploy on the reset day; nothing said what the rehearsal costs on D1's Free plan (every
  row imported and copied counts against the account's 100,000 rows written a day; past it D1 refuses writes until
  00:00 UTC) or that importing an export into a database with BEFORE INSERT triggers is untested; the snapshot path
  `--before .secrets/…` was resolved against `scripts/` (pnpm's working directory), not where pnpm was run; a rollback of
  the admin Worker leaves the `*/5` trigger with old code, so Neon wakes every 5 minutes; `operations.md` "Retention"
  said the job is not deployed; "What sandbox-dev runs" stops at 2026-11-12; "Neon compute" calls the admin's code
  "9d09e6b2", which is not a commit in this repository. **Done:** phase 2 rewritten (the ledger first, then the
  snapshot, the bookmark, one apply of 0022 to 0027, the comparison, the console's 0004), 0.10 the rehearsal, the
  retention wait, the costs and the untested import, where P6's `0030_app_user_ids.sql` (merged into `next` with PR 148
  while this branch was open) and P2's `0028_platform_keys.sql` and console `0005_platform_key_step_ups.sql` slot in
  (after 0027 and 0004, in the same commands; 0030 adds triggers on `apps` only, so `ledger-check` needs no step for
  it); `ledger-check` resolves a relative `--before` or `--out` against INIT_CWD; the admin's `*/30` in the
  rollback rows; "Retention" and "What sandbox-dev runs" corrected; "9d09e6b2" marked unverified (probably a Cloudflare
  version id; no remote read was made). **To confirm:** the ledger before D1 in phase 2 (it is the step that depends on
  Neon's reset, so a failure there stops the deploy before anything changes).
- **Found 9, tests that failed under load** (load average 27 to 43 with five agents running): `packages/web`
  `home-link-cancel.test.ts` counted event-loop turns while WebCrypto ran on the thread pool (now waits for every
  WebCrypto call in flight, then counts quiet turns); `share-check.test.ts` read `accountsChanged` before its port message
  arrived (now waits for the one after the disconnect; its polling is bounded by 10 s of real time, not 300 polls);
  `apps/api/test-anvil/halts.test.ts` read a count before the transaction was mined (`sendMined` waits for the receipt);
  `packages/console-core/test/names.test.ts` held names to 20 ms of wall clock (now to how the cost grows from 32 to 64
  characters and against a plain name, best of five batches); `apps/api/test/vault-consents.test.ts` held a request to
  250 ms (now to no retry timer set, with the one-read count); `apps/e2e/tests/hand-browser.spec.ts`'s Close and Done
  clicks raced a window closing itself (`clickToClose` accepts that close and nothing else); `apps/watchdog`'s tests get a
  30 s timeout (each takes about 10 ms; a starved workerd once took 5 s). Left: `apps/e2e/tests/home-shell.spec.ts:315`,
  no failure output to work from. **To confirm:** each of these.
- **Open decisions (the Tech Lead), from the preparation:** (1) the email budget: keep `dailySendBudget` 333,
  `appShares` (Stamp Trail 200) and `tighterLimits`, or lower them (`go-live-after-freeze.md` 5.4); (2) the deploy tag's
  name (recommended `sandbox-dev-<date>`); (3) Sodax's test scope: not marked as a shared wallet in this deploy
  (recommended; the mark is one way, D915); (4) the Sodax sample site's address, to check it before and after the
  deploy (it isn't in this repository).
- **After PR 151's review (2026-11-25)**, on the same branch (the review got no damaged 0027 past `ledger-check` from
  any starting level, nor a good one rolled back; each fix below has its test; each **to confirm (the Tech Lead)**):
  1. *M1:* `gen`'s refusal and the checklist no longer say `usage-setup <env> hyperdrive` prints the writer id (it
     creates configs, needs the token file the runbook deletes, and its "already exists" hint would break the deployed
     `USAGE_DB`): they point to the read-only `wrangler hyperdrive list` and the row named `usage.writerHyperdrive`,
     never the admin's.
  2. *M2:* the checklist's D1 restore after a `ROLL BACK` is to 2.6's bookmark; 1.8's only for damage found before 2.5.
  3. *M3:* after a ledger rollback, "Re-run afterwards" steps 2 to 5 only, never step 1 (it would re-apply the
     migrations at once, with no snapshot or bookmark); 0027 waits for the cause, a new rehearsal, snapshot and bookmark.
  4. *M4:* `wrangler d1 export --remote` takes the live database offline while it runs (wrangler's prompt says so):
     sign-ins fail for its duration; the rehearsal runs at a quiet hour, from 2026-11-26 (the demos' freeze has ended).
     The rehearsal's row count is a read-only `COUNT` query (`wrangler d1 info` gives no row counts).
  5. *L1:* the snapshot's schema read matches the three tables' names in any case (`lower(tbl_name)`,
     `instr(lower(sql), …)`): a `RAISE(IGNORE)` trigger `ON APP_CHANGES` was invisible.
  6. *L2:* every snapshot records the commit and whether `apps/api/migrations` was dirty, and the database's
     `d1_migrations`; compare refuses to judge (verdict "can't judge", exit 2) a dirty checkout or snapshot, another
     commit (unless `--other-commit`, which prints both), a database migration this checkout lacks, or no
     `d1_migrations`. "Unknown level" is its own verdict (exit 3), not ROLL BACK; but after 0027 a kind list other than
     0027's is that rebuild's damage, so ROLL BACK. The snapshot format is now `hana-id/ledger-check/v3`. The
     checklist's 1.4 checks the checkout's migrations are clean and the rehearsed ones.
  7. *L3:* the step list's test flags any CREATE, DROP, ALTER or RENAME into `security_events` (any case, quoting or
     name) in every file from 0022, and the "writes no ledger row" check covers every migration after 0021, 0027 and
     0030 included.
  8. *L4:* an unknown level reports only that, not `app_changes` and `guarded_changes` as changed. *L5:* a snapshot
     already taken after 0027 is warned about, and "identical" says it proves nothing.
  9. *L6:* the checklist's retention check applies on any day the month's run hasn't completed, not only the 1st.
  10. *L7:* the playbooks `near-relay-budget-high` and `near-relay-balance-low` and `mainnet-readiness.md` 1.21 give
     sandbox-dev's values after judging (5 and 2 NEAR); `docs/playbooks.md` regenerated.
  11. *L8:* the names test's 2,000-character block holds the cost ratio over a quadrupling (2,000 against 500
     characters) under 32, between quadratic's 16 and cubic's 64, and each call under 2 s. A doubling ratio under 8, as
     asked, failed once in verify at 8.9 for a rule measured as quadratic (0.15, 0.38, 1.27, 4.53 ms at 500 to 4,000
     characters): a doubling leaves too little room between quadratic's 4 and cubic's 8 for a loaded machine's noise.
     **To confirm.** *L9:* `clickToClose` requires the window open and the button visible before the click and accepts only
     the "has been closed" error. *L10:* the vault-consents check refuses any timer over 0 ms.
  12. *L11:* `deploy-check <env> --usage-binding` reads the `USAGE_DB` id from `apps/api/wrangler.jsonc` and asks
     `wrangler hyperdrive get <id>` (a new read-only remote call) for its name, which must be `usage.writerHyperdrive`
     (the admin's config named as such). Tested against fixtures only: **untried against Cloudflare**, in particular
     the shape of wrangler's output.
  13. *Nits:* 0030 in the lists of additive migrations; the deploy list's `migrations list` before the bookmark.
  14. Merged `next` @ `2545dee2` (PR 152, D923) in; D923 sits before this entry.
  15. Merged `next` @ `287ec88e` (PR 150, the tidy-ups, D922) in. `packages/web/test/auth/home-link-cancel.test.ts`
     keeps one way of waiting: `idle()` awaits every WebCrypto call in flight and counts quiet turns (this branch); the
     wait for the page's relay read is PR 150's, by the clock (up to 5 s), awaiting WebCrypto calls on the way. The file
     passed 20 runs of 20 with 16 CPU-bound loops beside it (load average about 31). The checklist's re-parse of stored
     labels is now `admin labels:check` (D922); this deploy stores none before it.
- Address impact: **none.** Checked: no file under `contracts/hana-signer` changes between `develop` and `next` or on
  this branch; `packages/core/src/ckd.ts`, `derivation.ts`, `layouts.ts`, `wallet-record.ts` and
  `packages/web/src/vault/record.ts` are unchanged; the manifest's `ckdNetworkKey` is unchanged; this branch touches a
  deploy script, a config generator, the NEAR relay's spend limits, tests and docs only.
- **Settled by the Tech Lead (2026-11-26)** (he answered "ok all" to the recommendations). For the coming sandbox-dev deploy: (1) the email budget stays 333 a day (`dailySendBudget`, with Stamp
  Trail's 200 and the tighter limits as they are); (2) the deploy tag is `sandbox-dev-<date>`; (3) Sodax's test
  wallet is **not** marked as shared in this deploy (the mark is one way); (4) the Sodax sample site's address is
  settled and kept in the local deploy list only, never in the repository.

