### D956. More chance test failures, each fixed at its cause: migration 0033's test compares rows, not D1's timing metadata; Passport Home's failed-read test keeps one network route for the whole test (a route removed under a request still in it ended the test); the CI-changes tests call the script's rules in their own process and the SDK build tests compile a fixture without the DOM library; `popup-close.spec.ts`' quick-close cases on a paused clock (D942's open case); the names' backtracking test times its lengths in turn; two platform API tests make fewer round trips; no product fault found
- Date 2026-12-03 · Status: **built** (branch `fix/flaky-tests-1203`, from `next` @ `86d29403`, not merged, nothing
  deployed); **asked for by the Tech Lead 2026-12-03** (the tests seen failing by chance on 2026-12-02 on branches
  that did not touch the code under test, and three review nits from PR 181) · Amends D942 (closes its "To confirm" 7,
  the quick-close cases on the real clock) and D953 (a clause on "an org: 1000", from PR 181's review) · Relates to
  D944 and D953 (the same method) · Built: `apps/api/test/migration-0033.test.ts`;
  `apps/e2e/tests/home-sign-ins.spec.ts`, `apps/e2e/tests/popup-close.spec.ts`, `apps/e2e/README.md`;
  `scripts/ci-changes.mjs` (`decide` takes a `cwd`, `outputsOf` exported; nothing else changes),
  `scripts/test/ci-changes.test.ts`, `scripts/test/sdk-pack.test.ts`; `apps/api/test/limiter-helpers.ts` (new) with
  `platform-limits.test.ts`, `console-kill-limits.test.ts`, `surface-buckets.test.ts`;
  `apps/api/test/platform-request.test.ts`; `packages/console-core/test/names.test.ts`; `docs/operations.md` ("CI and
  git", the unit tests' bullet and the timings) · Number note: D951 is held by a branch in flight; on `next` the last
  is D955
- **Method** (as D944 and D953): each failure's own log first (verify keeps every step's log in the system temp dir),
  then what the test spends its time on or what it races, a deliberate reproduction that gives the failure's exact
  signature, the fix, and the same reproduction passing; then each changed file 20 times under deliberate load, the
  old (`origin/next` @ `86d29403`, a worktree of its own) and the new side by side, beside `yes` CPU burners, with the
  other agents' work on the dev Mac (16 cores) as well. Load averages are the 1-minute figure sampled during the runs.
- **1. `migration-0033.test.ts` "platform_requests: a row only beside its own credential’s ledger row …": D1's timing
  in a deep compare.** The test read `SELECT * FROM platform_requests` before and after five refused writes and
  compared the two D1 results whole with `toEqual`. A D1 result carries `meta`, and `meta.duration` and
  `meta.timings.sql_duration_ms` are each query's own time in whole milliseconds: 0 or 1 for this query. Measured
  with a probe (the same query 300 times against the first answer): 3 of 300 differed on a quiet machine, 1 of 300 at a
  load average of 71, always only in those two fields. So the test failed whenever the two reads straddled a
  millisecond, load or not (more often under load), and its subject (the rows, and the refusals) was never in
  question. **Fix:** it compares the rows (`rowsOf`, the file's own helper), and asserts there is exactly the one row
  first. Searched for the same pattern: every other migration test, and every API, console and admin test, compares
  `.results`, a `.first()` row, counts, or uses `toMatchObject({ results })`; the scripts' `better-sqlite3` reads
  return plain rows. This was the only one. Mutation check: with the update trigger dropped and the row's
  `body_sha256` changed before the second read, the test fails on that field. Loaded (5 at a time a side, 24 burners,
  load average mean 92, max 131): before 20 of 20 passed (the chance is about 1 in 100 a run), after 20 of 20.
- **2. `home-sign-ins.spec.ts` "a failed read (both providers, or only one) … Try again reads it": a route removed
  under a request still in it; a test fault, not a race in Home.** The failure's log (verify, base 5530, 2026-12-02)
  has two errors, the first `route.fulfill: Route is already handled!` in the test's own route handler, the second the
  "expected 1 row, got 0" reported, whose call log ends "Test ended" after 3.5 s of the test, not the 10 s wait: the
  first error ended the test while the last check was still waiting for the list. Cause: a read asks both providers
  for both views at once and fails at its first error (`readOne`'s `Promise.all`), so when the test sees the failure,
  the other view's request can still be in the test's handler (`route.fetch()`, then `route.fulfill()`). The test then
  called `unroute`, which left the page with no route; Playwright then lets every request still in a removed handler
  go on to the network (`removeRequestInterceptor` continues the routes in flight), and the handler's later
  `fulfill` throws, failing the test wherever it then is. Under load the handler's fetch is slow enough for that to
  land during the last steps. **Reproduction:** each `get_account` view held 300 ms in the handler, and the test kept
  open 3 s after its last check (as a slow final read keeps it open): before, 10 of 10 failed with the same two errors;
  after, 10 of 10 passed. **Home itself:** a retry starts only from the failed state (`load` returns at once while a
  read is in progress, and the button exists only once one has ended), each read's answer is checked against the
  sign-in it began in (`epoch`, the scope), a failed read is never kept, and a stale request's answer has nowhere to
  go: the page can't show an empty list after a successful read. **Fix (the test):** one route for both providers for
  the whole test; which providers answer with an error is a value the test changes between steps (`downNow`), read
  when a request reaches the handler, so a request of an earlier read is answered as before and never orphaned; at the
  end `unrouteAll({ behavior: 'wait' })` lets any such request finish before the page closes; and the last step also
  checks the problem text is gone. Mutation checks (Chromium): with one provider's word taken when the other fails,
  the second step fails (`sign_ins_unreadable` not shown); with Try again not reading, the last step fails (0 rows).
  Loaded (the whole spec file, 9 tests, 20 times a side side by side, 6 workers each, Chromium, 16 burners, load
  average mean 83, max 115): before 179 of 180 passed, the one failure this test with the same two errors as
  2026-12-02's; after 180 of 180 (this test 20 of 20).
- **3. `ci-changes.test.ts` "the EVM delegate (Foundry, D841) …" and `sdk-pack.test.ts` "buildPackage cleans the
  outDir …" (each timed out at vitest's 5 s): processes.** `ci-changes.test.ts` started a Node process for every list
  it classified (16 in its path rules, 2 in the EVM test besides the script's import) and one for every CI run it
  checked (each then running git 2–4 times). `buildPackage` runs `tsc` twice (`--showConfig`, then the build), each a
  Node process loading TypeScript; the fixture compiled against the default library for ES2022, the DOM included: 65
  files, 0.7–1 s of type-checking TypeScript's own declarations a compile on a loaded machine, for two one-line source
  files. **Fixes.** (a) `ci-changes.test.ts` imports the script once and calls its rules (`classify`, `evmChanged`)
  in the test's process, and its CI runs call `decide` (which now takes the repository's folder, `cwd`; CI's own run
  is unchanged) and `outputsOf` (the outputs `main` writes, now one function): the same code; git still runs for real
  in a real repository, which is what those tests are about. The command line is checked once a section: `--classify`
  prints the rules' answer, and the CI path (CI_EVENT, CI_REF and CI_BASE in, `$GITHUB_OUTPUT` and the log out) gives
  the decision's outputs, the log checked exactly. (b) The SDK build fixture sets `lib: ['ES2022']` and `skipLibCheck`:
  59 files and no declaration checking, about a third of the compile's time; what `buildPackage` does with tsc's
  output, these tests' subject, is unchanged, and a type error in the fixture's source is still refused (TS2322). What
  remains is two real `tsc` runs a test (the release build's own), so the two `buildPackage` tests get a limit of
  their own, 30 s, with the measurements in a comment, as D953 gave `platform-guide-java.test.ts`. Mutation checks:
  the EVM folder counted as Rust (2 tests fail), `outputsOf` without the Playwright projects (3), `decide` ignoring
  `cwd` (6), `--classify` dropping a file (1), `main` ignoring CI_EVENT (1); `buildPackage` not cleaning the outDir,
  not fixing the declarations, or taking tsc's error exit as success (1 each). Loaded (both files together, 5 at a time
  a side, 32 burners, load average mean 274–284, max 343–364): before 10 of 20 runs passed: "cleans the outDir" failed
  7 times and "fails on a type error" 5 (medians 4.76 s and 4.71 s, max 6.34 s and 5.30 s, against the 5 s limit);
  the EVM test median 0.26 s, max 0.56 s; after 20 of 20: the two `buildPackage` tests medians 2.04 s and 2.35 s, max
  3.60 s and 3.12 s; the EVM path-rules test 0 ms; the CI-run tests 0.44–1.22 s median (from 0.62–1.66 s), the two
  command-line checks 1.06 s and 2.57 s median, max 2.57 s and 3.43 s.
- **4. `popup-close.spec.ts`' quick-close cases (D942's open case): fixed.** "closed within 8 s on Google’s page" (from
  the chooser's click and from a Google-only app, every browser) closed the popup 2 s after Google's page in real
  time and expected the vault's watch to take it for a COOP switch, which it does only within 8 s of the popup's
  `google` signal on the vault's clock (`performance.now()`, `POPUP_WATCH.severWindowMs`): the steps between (the
  trip to Google, the wait for the partner's `loginProgress`) took over 6 s once under load, and the vault rightly took
  the close for a real one. The test also waited 5 s in real time and then fast-forwarded to 5 s short of the 90 s
  deadline, so over 10 s of real steps there would have fired the deadline early too. **Fix:** the test pauses the
  pages' clock (Playwright's clock is every frame's and window's, the vault's and the popup's included) before the
  login starts, 10 s ahead (a pause can't be set in the clock's past), and from then on moves it only itself: 2 s on
  Google's page (`runFor`), the close, 5 s of the watch's reads (`runFor`: a close taken for a real one would end the
  login in these), the fast-forward to 5 s short of the deadline, past it, then the close's 1 s grace (`runFor`). The
  flow itself needs no timer while paused (the popup leaves for Google on the vault's ack, D400). No real-time wait is
  left in these cases; each now takes about 1–2 s, from about 8 s. **Reproduction:** 7 s of real time added before the
  close: the old test fails in both cases (the login ended `login_cancelled` at once), the new one passes. Mutation
  check: with the vault's COOP window switched off (every close a real one), both new cases fail at the "pending"
  check. Loaded (the whole spec file, 8 tests, 20 times a side side by side, Chromium, 6 workers each, 16 burners,
  load average mean 150, max 214): before 160 of 160 passed (the failure needs over 6 s between Google's page and the
  close, which this load did not give; the quick-close cases took 8.5 s each), after 160 of 160 (under 1 s each).
  The other cases ("closed on Google’s page" after 8.5 s, "within seconds") keep their real waits: those waits and
  the seconds a cancel takes are their subject.
- **5. `names.test.ts` "D891: no rule is slow … 64-character adversarial names …" (`verify --full` on `next` @
  `86d29403`, load average about 15): wall-clock ratios timed one length after the other.** It failed with "Passport
  1.1.1.1.1.1: 2,000 vs 500 characters: expected 45.89 to be less than 32". Each length's cost was the best of five
  batches, but all of the long name's batches ran first and then all of the short one's, so a busy few hundred
  milliseconds of the machine (or the first, unoptimised calls) fell on one length only. That name's real ratio is 7
  to 9 on a quiet machine and 18 under heavy load (the version step is quadratic, D924): the bound of 32 sits between
  quadratic (16) and cubic (64) growth over the quadrupling, so the bound is right and the measurement was not.
  **Fix:** the lengths compared (and, in the 64-character part, the plain name) are timed in turn within each of seven
  rounds, their order swapped every round, after one warm-up call each, and each keeps its best round, so a busy moment
  falls on both alike. The bounds (32 over the doubling at 64 characters and over the quadrupling at 2,000, 200 against
  the plain name, 2 s a call) are unchanged. The batches are halved (20 and 10 calls; seven rounds instead of five),
  and the test gets a limit of its own, 30 s, with its timings in a comment: at a load average of about 200 it took
  2.5–2.8 s (3.5–3.9 s before), near vitest's 5 s. Mutation checks: a cubic loop added to `passportProblemIn` fails
  it (ratio 68 against 32, on the 2,000 characters); an exponential pattern (`/^(?:PPP|P{3})+\p{Nd}/u`) fails it (844
  against 32, on 64 characters), and a slower-growing one (`/^(?:PPPP|P{4})+\p{Nd}/u`) fails both the old test and the
  new (36 and 33 against 32).
  Runs (20 a side, one after another, the other agents' load only, mean 94–104, max 98–123: the coordinator asked for
  no deliberate load beside its pre-deploy run): before 20 of 20, after 20 of 20. The failure itself was not
  reproduced; the fix is to the measurement's design.
- **6. Three 30 s timeouts in `apps/api` in the pre-deploy `verify --full` (2026-12-03, load average past 180 while
  this branch's deliberate load ran beside it).** (a) platform-request "N2: a sustained console flood never holds back
  a platform kill switch" made its flood's 800 console calls through the limiter's stub, one round trip each (D953's
  cause). **Fix:** the flood is made inside the object (`inside`, `consoleIn.ordinary`: the same `consoleAdmit` the
  console's guard makes, at the same times; the guard's only other work, the breaker's notice, needs breaker calls,
  which the flood has none of), one round trip a step; the kill switch still goes through the stub, and the test now
  also checks the flood was refused in part. 59 ms alone. Mutation check: a platform kill switch also needing the
  console's global bucket fails it (0 of 10 admitted). (b) platform-request "the routes are the key’s two …" sends
  422 authenticated requests that must all be 404 (every ConsoleRpc and AdminRpc method's name as a path, GET and
  POST). **Fix:** eight at a time (each its own nonce and address), all still checked, and a limit of its own, 90 s:
  0.6–1.2 s alone where one at a time took 1.1–2.9 s (and 3.4 s against 5.0 s at a load average near 100). Mutation
  check: a `.../accept` path answered 405 fails it. (c) evm-sponsor "D869: a rejected batch (cause …) later closed as
  used elsewhere" takes 0.14–0.21 s alone: a 30 s timeout is not its work growing, and its path waits on no timer
  (the receipt poll is not reached on a rejection). **Not fixed:** its cause needs the failure's own log and a loaded
  reproduction, and deliberate load is paused; a candidate for the next pass.
- **Review nits from PR 181.** (a) D953's "Neighbours" says that "an org: 1000" no longer writes its alert events
  while filling (the alert tests still go through `admitLinkLookup`). (b) `inside` and the in-object call helpers
  (`platformIn`, `consoleIn`) are in one file, `apps/api/test/limiter-helpers.ts`, with D953's reason, instead of
  written out in three. (c) Two lines of `docs/operations.md` ("CI and git": the unit tests' bullet and the timings)
  re-wrapped to the file's width.
- **No product fault.** Items 1 and 3 were the tests' own comparison and processes; item 2 was the test's route
  removed under a request; item 4 the test's real-time steps against the vault's clock, which behaved as designed.
- **verify's unit step (a recommendation, not changed).** Each package's vitest takes up to cores − 1 workers (15
  here), and verify runs four packages at once (the API suite in its own lane): up to 60 test workers on 16 cores
  from one verify, before the other agents' runs. The API suite, the longest, used 2.7 cores on average (D953): its
  time is round trips, not CPU, so it gains little from 15 workers and loses little with fewer. Capping every unit
  package at a quarter of the cores (`--maxWorkers=25%`, 4 here; 16 for the step) would cut the contention that made
  this decision's timing tests fail, and should cost little wall time, since the API suite's lane remains the step's
  long pole; it was not measured, because a fair measurement needs a quiet machine and deliberate load was paused.
  Recommended as the next change to verify, measured first (the step's time with and without the cap, quiet and
  loaded) before it is made.
- **Not done, and why.** No retries, no blanket limits, no longer waits. The other real-clock waits in the e2e suite
  that D942's "Not done" (3) lists stay (their real timing is their subject).
- Added 2026-12-04 (PR 194, merged into `next`): another kind of test failure, not by chance but **by date**. Three
  D951 read-limit tests in `apps/email-issuer/test/directory-rpc.test.ts` failed from 2026-12-04 (ten more would
  have from 2026-12-05). They ran at fixed times on 2026-12-02 and 03; the limiter's alarm, set a day after that time,
  rang at once under the real clock and cleared the stored day. Test-only: a deployed Worker has only its own clock.
  Fixed by running them a year ahead of the real clock; `packages/web` `home-devices.test.ts` now starts its clock at
  its fixtures' time (its sign-ins would all have expired on 2027-01-15). **Still to move off fixed dates**, before
  each starts failing: in `apps/api`, `rate-limiter-marks`, `home-identity`, `platform-request` and `platform-guide`
  (about 2027-01-15); in `apps/email-issuer`, `limits` (about 2027-01-16), `adapters` (2027-01-21), `review`
  (2027-02-04), `support-links` and `dev-limits` (March 2027).
- Added 2026-12-04: the fixed-date tests above moved off fixed dates in PR 199 (merged into `next` 2026-12-04). Tests
  that fail **by time of day**, found by an independent review the same day, are fixed on branch
  `fix/midnight-sensitive-tests` (test-only): tests on the real clock that assumed they stay inside one minute, hour or
  UTC day. Each now starts a second into a minute (`startOfMinuteClock`), from a morning a year ahead (the email
  issuer's `AHEAD`), 12 hours on when within hours of a midnight (`midDayAhead`, for the EVM sponsorship's rows aged an
  hour back), or waits out a UTC day's last 15 s (`dayHeadroom`, for rows read back through another Worker's clock);
  each proven with the clock moved to 23:59:50 UTC and to xx:59:50. A product edge the same runs found: a daily budget
  spent on the limiter object's clock and settled on the caller's earlier time, so a reservation timed just before
  00:00 UTC that reached its object just after it was counted in the new day, its give-back did nothing (the new day
  erred high) and a charge above it was dropped. Fixed on branch `fix/budget-window-at-midnight`: `RateLimiter.spend`
  counts in the window of the caller's time (never past the object's clock), the one `giveBack` and `charge` name;
  that window takes counts, within its own max, until `CALLER_CLOCK_LEAD_MS` (5 s) after it ends on the object's
  clock, then refuses (retry in 1 s) and is deleted; callers and schema unchanged.
- Added 2026-12-07: the address-shape rule's "no rule is slow" test (web `home-page.test.ts`, its ratio over four
  times the characters under 10) failed in about ten verify runs on 2026-12-07 under the other agents' load (ratios
  10.5 to 15.8; `hasAddressShape` itself measured linear, 3.7 to 4.0 times the work), and passed run alone. The best
  of seven interleaved rounds (item 5's fix) was not enough: a batch on the long text ran four times as long as one on
  the short, so it was likelier to be cut by the scheduler in every round while the short text's best round still fit
  a quiet moment, and wall-clock time counts the time the thread waits for a core. **Fix (test-only, branch
  `fix/slow-rule-test`):** a shared measure, console-core `test/cpu-cost.ts` (`perCallCosts`): this thread's CPU time
  (`process.threadCpuUsage`; wall clock on Node before 22.19), each function repeated in a sample to about 2 ms of it,
  so a sample on a long text and one on a short run about as long, and the best of nine rounds, interleaved and
  swapped as before. The lengths are 16 times apart, not 4, so each bound sits a factor of 4 from both the growth it
  allows and the one it refuses. The test moved to console-core `address-shape.test.ts`, beside the function (PR 207
  moved it): 20,000 characters against 1,250, under 64 (linear 16, quadratic 256; the bound against a plain name, 200,
  unchanged). Item 5's sibling, `names.test.ts`, takes the same measure: its 64-character part keeps its bounds (32,
  200); its long names go from 2,000 against 500 under 32 to 4,000 against 250 under 1,024 (quadratic 256, the version
  step's own about 90; cubic 4,096), one call still under 2 s. Measured, quiet: the address-shape ratios 15.7 to 16.5,
  against a plain name 3 to 35. Loaded (24 CPU burners for the runs' duration only, load average mean 147, max 200;
  20 runs a side, side by side): the new tests 20 of 20; the old test 19 of 20, its one failure today's signature
  ("MMMM… 22222222222222220: 5,000 vs 1,250 characters: expected 10.92 to be less than 10"). Mutation checks (each
  reverted): an unanchored scan to the end (`/[^\u0000]+\u0000/u`) fails it (212.6 against 64; the old test 14.7
  against 10), a greedy prefix that backtracks (`/[\p{L}\p{N}\s]*[\p{L}\p{N}]{40}/u`) fails it (283.0; old 16.4); in
  `names.test.ts`, a cubic loop in `passportProblemIn` (1,637 and, with a larger constant, 2,390 against 1,024) and
  item 5's exponential pattern (581.7 against 32).
- Added 2026-12-07 (later): web `vault/near.test.ts` failed twice in verify that day with an unhandled "Timed out
  waiting for reply to hana_logout", each time blamed on another test, all tests passed. Cause: "the session ending
  mid-wait stops it …" started `hana_logout` with `void` and never awaited it; the sign-out replies only after it has
  cleared what is stored, after the request it ends has replied, so its reply usually came after the test ended, its
  tab closed and the reply was lost; the harness's wait (`request`, 8 s of real time) then ran on and rejected inside
  whichever test was running, if the file still had 8 s to go (it did only under load). Reproduced deterministically
  (no CPU load): that reply held 300 ms and its wait cut to 500 ms gives the same signature on `next`, and nothing
  with the fix. **Fix (test-only, branch `fix/near-logout-flake`):** the test keeps the sign-out's promise and
  asserts its reply (`result: null`) before it ends. The harness (`test/vault/harness.ts`) now ends any wait still
  running when its tab closes (each file's `afterEach` closes its tabs), with an error naming the test that started
  it: a request a test leaves unsettled fails at once, on a quiet machine, in place of a late failure under load. That
  found 16 more, the same latent fault, each now settled: `partner-labels-window.test.ts` 6 (a declined payment's
  reply, 4001, never read), `partner-labels-code.test.ts` 5 (the same, NEAR), `popup-close.test.ts` 3 (two sign-ins,
  now cancelled with `login_cancelled` read; a link task, ended by a sign-out), `email-login.test.ts` 1 (an export,
  now ended by its window's hello, `null` read) and `email-sharing.test.ts` 1 (a second approval, now declined, and
  the first's 4001 read). No other test uses the harness unsettled (the whole web suite and sodax's `multisig.test.ts`
  pass with the guard); the other `void …request(` calls are a lock's callback, a request already caught
  (`consents.test.ts`) or the SDK client's own fakes, which have no deadline.
- Added 2026-12-07 (third): the chance failures left that day, each found at its cause and proved without load
  (branch `fix/chance-failures-1207`, test-only). (1) e2e `home-addresses.spec.ts` "“4H44” of an address on record is
  in the page": the 4-character pass read the logo's SVG path data (`…-23.9H446.2V0Z…`). It now reads the markup with
  the values no one reads taken out (`tests/address-leaks.ts` `readableMarkup`: SVG geometry, inline CSS, the page's
  `/assets/` paths, whose hashes are in a Stellar address's alphabet, `data:` URLs, and `<meta>` tags, whose build id is
  hex); the 8-character pass still reads all of it. Unit-tested on markup built from the real logo
  (`test/address-leaks.test.ts`: every path word a Stellar address could hold matched under the old rule, none now;
  pieces in text, ids, classes, data attributes, links elsewhere and labels still caught). `app-name-windows.spec.ts`'s
  4-character piece is looked for the same way. (2) admin `status.test.ts` "crosses the real API, console and email
  issuer Workers…": the tile judged the time the real Workers measured for their D1 query (over `DB_SLOW_MS`, 1 s, at a
  load average near 60). The real methods still answer; only that time is set (5 ms) before the page judges it; the
  slow rule has its own test with set times. Repro: the real answer with 1,500 ms gives "expected 'warning' to be
  'ok'". The other tiles' tests read set times or a stubbed fetch, whose time in workerd moves only at I/O. (3) api
  `platform-ops.test.ts` "the switch off, a freeze … or the key revoked between the plan read and the batch": 21 cases
  in one test, about 1,365 D1 statements and 126 batches in a row (80% building each case's org), 0.9 s quiet, over 30 s
  with the unit lanes sharing the local D1: now one test a case (about 65 statements, 30 ms). (4) scripts
  `ledger-check.test.ts` "a rebuild that loses a row…": 20 cases, each on a database rebuilt from every migration (60%
  of 0.5 s): now the database and its snapshot are made once and each case is its own test inside a savepoint rolled
  back after it (7 ms), with a last test that the database is as made (without the rollback, it and 3 cases fail).
  (5) api `identity-limits.test.ts` "the object’s alarm deletes expired markers": **a product fault, not changed, for
  the Tech Lead.** `RateLimiter.reserve` (and `reserveFresh`) answer before the sweep alarm is set: the marker is written,
  then `void this.scheduleMarkerSweep(…)` awaits `getAlarm()` before `setAlarm()`, outside the object's output gate.
  Shown inside the object: straight after `reserve` returns, the marker is there and no alarm is (3 of 3). If the
  object goes away in that gap and no later `reserve` reaches it (a session's `identity-proof:` object often gets
  none), the expired marker is never swept (L2's "swept by an alarm"). Proposed: make both async and await the sweep
  (the test-and-set stays atomic: its reads and write come before the first await); the test is left as it is.
- Added 2026-12-07 (fourth, branch `fix/reserve-sweep-alarm`, the product fault of (5), fixed with the coordinator's
  go-ahead: it restores D475's behaviour and changes nothing a user sees). `reserve`, `reserveFresh`, `reserveNonce`
  and `hitMark` are async and await the sweep: the test-and-set's reads and write still come before the first await
  (atomic), and the answer waits until the alarm is armed. If `getAlarm` or `setAlarm` fails, the marker is taken back
  and the call fails, logged `marker_sweep_unarmed`: no reservation passes without its sweep, and none is left with
  nothing to delete it. Only the call's own marker is taken back: every marker write records itself as the key's
  writer in memory (`markWriters`), so one `release`d and written again meanwhile stays, even with the same end (the
  stored value alone couldn't tell them apart). `hitMark` is the exception (after #219's review): its marker is only a
  hint to write `last_used_at` once an hour, so a failure answers `marked: false` (logged `hit_mark_unmarked`) and the
  platform request goes on, its windows counted; `reserveNonce` still fails closed. Passkey sign-in's IP block
  (`recordPasskeyMismatch`, from PR 213): its marker is taken back and logged `passkey_alarm_failed`, the 422 answer
  is unchanged and the address isn't blocked (its held relay slots still slow it). Every caller already awaited the
  stub. Left as is:
  if the object is lost between the marker's write and `setAlarm` (two storage commits), the marker waits for the
  object's next marker call, as before. `rate-limiter-marks.test.ts` holds `setAlarm` open to show each call answers
  only after it, and fails it to show the take-back (4 tests fail on the old code, with unhandled rejections; the
  same-end case fails with a take-back by stored value);
  `identity-limits.test.ts`' test checks the alarm straight after `reserve` and runs it on a marker made expired
  (no real-clock wait).
- Added 2026-12-07 (fifth, branch `fix/chance-failures-1207b`, test-only): the next chance failures, each at its
  cause. (1) api `platform-limits`: "`caller_clock_ahead` is logged at most once a minute" and M1's key window used the
  real clock; five calls or a filled minute window straddled a minute boundary (two log lines; the next call admitted).
  Both now start a second into a minute (`startOfMinuteClock`); a repro moving the clock a minute mid-test fails both
  old assertions. Logging once a calendar minute is the intended bound on log lines, not a fault. The same in
  `home-mismatch` (its per-key minute and its one-event-a-day test). The file's other tests and `console-kill-limits`
  (frozen `ownClock`), `identity-limits` and `platform-ip-limit` were already pinned. (2) api `login-relay` and
  `platform-request` sent 162 and 64 real requests to reach a limit (30 s timeouts; the timed-out test's requests then
  logged into the next test's count): the windows are now filled in the limiter object and the handler sends the last
  few. (3) smoke `direct-page`: the page's first import (its transforms queued at the vitest server) ran inside the
  first test; it now runs while the file is collected. (4) email-issuer `gen-contract-fixture` derived its RSA key
  twice (0.22 s of BigInt each); once now, checked against the committed fixture's key. (5) `governance.rs`
  `v4_upgrade_across_the_toolchain_step…`: the world's shared client, pending 3 minutes, came due during a slow
  rollback (the sandbox clock follows the wall clock); it now comes into force before the snapshots, and the test's
  own pending changes wait 6 hours, not 10 minutes; `v3_to_v4_upgrade_through_the_dao_keeps_every_view_and_path` read
  `.link_stats.current` (an on-the-hour count) either side of an hour's end: the upgrade world now starts in the first
  20 minutes of an hour, before anything is made. Not found: email-issuer `gen-wrangler`'s IDENTITY_SEAL_KEY test
  (18 ms of file writes, 5.15 s once: no wait or CPU work of its own) and api `evm-sponsor-relayer`'s D869 test
  (0.22 s; failed twice in other worktrees' runs, differently); left as they are.
- Address impact: **none.** Tests, the RateLimiter's marker calls waiting for their alarm (D475's behaviour, nothing a user sees), a test-only parameter of the CI-changes script and docs; no contract, key, path or
  derivation change.

