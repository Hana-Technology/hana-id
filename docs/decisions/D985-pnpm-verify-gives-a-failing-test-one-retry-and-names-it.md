### D985. `pnpm verify` gives a failing test one retry and names it loudly; a failed `--full` can be resumed; Playwright's workers follow the machine's load; six load-sensitive tests fixed at their cause; two working rules for merges
- Date 2026-12-08 · Status: **the Tech Lead said yes to both changes, 2026-12-08** (the one retry, and resuming a
  failed `--full`), and approved the two working rules below the same day · Built: branch `chore/verify-retry-resume`,
  from `next` @ `10dc1494`, not merged, nothing deployed (PR 245; changed after its independent review the same day,
  the dated line at the end): `scripts/verify.mjs`, `scripts/verify-stamp.mjs`, `scripts/vitest-retry.mjs` (new),
  every vitest config, `scripts/lib/deploy-env.ts`, the never-retried Playwright specs and vitest race tests, the tests
  below · Docs: `operations.md` ("CI and git": the retry, the resume, the workers, the tier table; "The verify
  record"), `apps/e2e/README.md`, `README.md`, `roadmap.md` ("Test stability", the known issue of the approval window
  closing by itself).
- **Why.** Several agents work on one machine. Under load (load averages of 17 to 53 on 16 cores on 2026-12-08), a
  handful of tests failed by chance, and each failure threw away a whole `--full` run (about 20 minutes) or a standard
  run. The old rule (D413, D942: no retries, rerun when idle) cost hours a day and still let the same flaky tests
  through on the next try, with no record of it.
- **The retry.** A failing test gets one more try; a test that fails twice fails the run. A test that passed only on
  its retry doesn't fail the run, but the step's result says `pass (N passed only on a retry)`, the run ends with a
  block whose every line starts with `!!!`, headed `PASSED ONLY ON A RETRY`, naming each test and its step, and a
  `--full` pass's record keeps the list, which `deploy:env` prints. Each such test is still a bug to fix at its cause.
  - vitest (the unit tests, including the vitest unit suites of every package; the API's `test:sandbox`; both anvil
    lanes): vitest's own `retry: 1`, switched on only by `HANA_TEST_RETRY=1`, which verify sets on those commands.
    Every vitest config spreads `verifyRetry()` (`scripts/vitest-retry.mjs`); outside verify it adds nothing, and any
    other value than 0 or 1 is refused. Its reporter writes each flaky test and each failed one, named from the repo
    root, to a file beside the step's log. Never for a race test (a limit racing can't pass, a token relayed once, a
    lock that lets one through): those set `{ retry: 0 }` on the test or its describe, and
    `scripts/test/no-retry-races.test.ts` fails when a test that looks like one neither sets it nor is on its reviewed
    list of the ones that aren't (each with why).
  - Playwright: `--retries=1` and a JSON report; its `flaky` tests are the ones named, and its own counts must match
    them or the step fails. `scripts/playwright-tests.mjs` (a reporter verify adds) writes each attempt as it ends, so
    a stopped or killed run still names what had failed; verify stops a step with SIGINT (Playwright then writes its
    report), SIGTERM 15 s later. The failed attempts' traces are copied beside the step's log before the next run empties
    `test-results`, and the `!!!` block says where. Never for the timing-dependent security checks, where a pass on a
    second try is a regression: eight spec files as a whole (`approval`, `approval-summary`, `approval-window-ui`,
    `approve-in-click`, `export`, `home-export`, `home-shell`, `mainnet-demo`: `test.describe.configure({ retries: 0
    })`) and single tests elsewhere in a `test.describe('never retried (D985)')` that sets it;
    `apps/e2e/test/no-retry.test.ts` fails when a test that looks like one (by title or by what its body checks) is
    outside such a scope. CI keeps `failOnFlakyTests`.
  - **Rust: verify reruns the failed tests once, for the sandbox lanes only.** They run with `--no-fail-fast`; verify
    reads each failed test and its target from cargo's own output and runs exactly those again with `--exact`, and
    the rerun must run that many tests and pass them all. No retry when the failures can't all be named for certain
    (a build error, a crashed or stopped test binary, counts that don't add up, doc tests). No retry for the contract
    crates' `cargo test`: those run in one process with no node, network or wall clock, so a failure there is never
    the machine's load, and a retry could only hide a real one. Rejected: no Rust retry at all (the sandbox lanes are
    the slowest and the most load-sensitive: their nodes' block production slows with the machine); rerunning the
    whole cargo command (minutes, and every other test run twice).
  - Never retried: the lockfile, gitleaks, the typecheck, the contract crates, the reviewed NEAR rebuild, the EVM
    delegate, the advisories, the docs checks (the docs step runs without the retry; in `--full` the docs packages'
    suites also run in the unit step with it, and the docs step still fails on their first failure), the pack check.
- **The resume.** `pnpm verify --full --resume` runs only the steps without a pass that still counts, and the
  lockfile, the secrets scan and the advisories. Each `--full` run on a clean tree keeps its steps' passes, one at a
  time as each passes, and at its end what failed (each failed step with its failed tests as far as they can be named,
  else its log), in `<git common dir>/hana-verify/parts-<tree>.json`; a plain `--full` starts that record afresh. The
  full pass is recorded for `deploy:env` only when every step that runs has a pass, saying `assembled from N runs`,
  when its oldest part started (the 7 days count from it) and every failure of the earlier runs it went past, which
  `deploy:env` prints as `failed in an earlier run, passed on resume`. **What an assembled pass shows**: each step
  passed once on this exact commit with the same tools and environment within 6 hours, and every failure on the way
  is listed. **What it doesn't**: that the whole check passed in one go. A test that failed in one run and passed in the
  next is listed, not hidden, and is a flaky test to fix as one that passed on its retry is. A failure that could hide
  a security regression is never resumed past: when a never-retried test failed (a race test, a timing-dependent
  security check), a step holding such tests failed without its failures all named, a stopped Playwright step left no
  result that can be read, a run didn't finish (Ctrl-C, a crash, a kill: each run marks the record unfinished until
  its end) or the checkout changed during a run, `--resume` carries nothing and runs every step as a plain `--full`,
  and no assembled record is written. Such a failure stays in the tree's record (any commit of it: an amend keeps the
  tree) through every later run until one run passes every step by itself, which records the pass, lists it and clears
  it, unless that run skipped its step. The record is written atomically, and each write takes in such failures another
  run put there. A pass is carried only when all of these
  hold, each tested in `scripts/test/verify-stamp.test.ts` and `scripts/test/verify.test.ts`:
  1. the same commit and its tree hash, and the same checkout folder (another commit with the same tree has another
     history, which the secrets scan reads);
  2. the tree clean when this run starts; the pass itself kept only while the tree was clean on the HEAD and tree its
     run started on (a run that sees its checkout change, after any step, rewrites the record with no pass and a
     failure that refuses a resume, and keeps nothing more: `passKeeper`); the run's own rules for the record
     unchanged (clean at the start and the end, HEAD unmoved);
  3. the same tools, as one hash: both Node versions, the platform, pnpm, git, gitleaks, cargo and rustc (in the
     checkout and each crate), cargo-near, cargo-audit, forge, anvil, cast;
  4. the same environment, as one hash: every variable by the hash of its value (never the value), and the contents of
     the files `NEAR_SANDBOX_BIN_PATH`, `SPUTNIK_DAO_WASM` and `SECRET_SCAN_CONFIG` name; left out (a short list in
     `scripts/verify.mjs`, `FINGERPRINT_ENV_IGNORED` and its prefixes): where the stacks listen, the workers, the lock's
     and the retry's own settings, `PATH` (its tools are counted by version; fnm puts a per-shell folder in it), and the
     shell's, terminal's and agents' per-session values (`PWD`, `SHLVL`, `TERM*`, `SSH_*`, `npm_*`, `WARP_*`,
     `CLAUDE_*` and the like), and `NoDefaultCurrentDirectoryInExePath` (read only on Windows; none of the tools here
     has it). `COREPACK_ENABLE_AUTO_PIN` still counts: corepack, which runs pnpm here, writes a `packageManager` field
     with it into a folder's package.json that lacks one. The record keeps the variables' names, so a refusal says
     which were set or unset since;
  5. the same commands for the step (the port base and `--workers=` aside);
  6. at most 6 hours old, at the start and again at the end (no record if a part grew older during the run); never
     from the future;
  7. no earlier failure that refuses a resume (above); a record of this format for this tree; never the lockfile, the
     secrets scan or the advisories.
- **Playwright's workers** follow the 1-minute load average read when the run is planned: up to half the cores busy,
  as on an idle machine; from there to every core busy, fewer in step, to 2 per stack. `HANA_E2E_WORKERS=<n>` (1 to
  64) sets them outright.
- **The tests fixed at their cause** (each run alone after the fix):
  - `apps/api/test-sandbox/stamps-site.test.ts`: `advanceTo` sent `sandbox_fast_forward` calls back to back. The call
    returns before the node's final block catches up, so the calls stacked: five of them (600 blocks for 120 s) left
    the final block 117 behind the head, past the genesis transaction validity period of 100, so the next
    transaction was refused `Expired` (2026-12-03's failure); under load a stacked forward outlasted the 60 s RPC wait,
    and the next test then timed out against the busy node (2026-12-08's). Now each forward waits until the final
    block reaches the head before the next one.
  - `apps/api/test-anvil/reorg-refusals.test.ts` case 11a: it sent its transaction with a bare
    `eth_sendRawTransaction`, which anvil's automine can answer before the block is in, so the next read could see the
    old state. It uses `sendMined` (waits for the receipt), as D924 did for the lane's other sends. An older failure
    of case 11c (2026-11-18) was not seen again and is not addressed here.
  - `apps/e2e/tests/approval-dividers.spec.ts` (WebKit): the window's 10 s wait for its headline included WebKit
    loading the window's page under load, and ran out with not even the loading view's heading shown. It now waits
    for the page's `domcontentloaded` first (bounded by the test's own limit); the 10 s is then for the window
    itself, as meant.
  - `contracts/integration-tests/tests/governance.rs` `a_failing_migrate_rolls_the_upgrade_back`: it compared
    `get_config` before and after the failed migrate exactly, but `exit_window` rolls to the block's UTC hour
    (`ExitWindow::at`), so a run crossing an hour (the sandbox's fast-forwards move block time) failed. It now compares
    with the earlier answer rolled as the contract rolls it (`rolled_to_hour_of`, with a unit test of its own).
  - `apps/email-issuer/test/support-links.test.ts`: the tamper set the stored ciphertext's last two base64url
    characters to `AA`; when the random seal already ended in `AA` (about 1 run in 4 000) nothing changed and the
    tamper went unseen. It now changes one character to a different one, and not the last, whose low bits base64
    doesn't use; the test checks the text did change.
  - `apps/console/web/test/ux.test.tsx` "a change whose time has passed is in effect…": the origins page shows its add
    form only after the on-chain owner read (`useChainOwner`, a request of its own after the page's); the test looked
    for the form's label at once (`getByLabelText`). It waits for it (`findByLabelText`). Seen in a standard run at
    load ~53.
  - **Not fixed: `apps/e2e/tests/demo-gas-free.spec.ts:118` (Chromium).** In 2026-12-08's failure the window opened
    by the first "Check in" closed within about a second, before it showed anything (the whole test took 3.2 s; a
    pass takes about 5 s), so neither the window's 8 s adopt timeout nor the stack's shared relayer (the admin lanes
    have their own) explains it. It passed 40 of 40 at load ~17 (`--repeat-each=8`), and the failing run's trace is
    gone. It is not a security-timing file, so the retry covers it and names it; the next failure's trace is the
    lead. A change that would let the vault keep a click's window open while its pre-approval work runs was tried and
    set aside: it changes D941's behaviour (the stamps site's Continue) and the approval window's protocol, which is a
    decision of its own.
- **Two working rules, approved by the Tech Lead 2026-12-08:** (1) reviewed branches may be merged together and the
  result given one standard `pnpm verify`; (2) a docs-only branch needs only `pnpm verify --quick`.
- **Unchanged:** one `pnpm verify --full` before every deploy; a standard `pnpm verify` before anything touching
  sign-in, keys or the approval window reaches `next`.
- **After PR 245's independent review (2026-12-08):** the review found the resume gate mostly failing safe and the six
  fixes real, and asked for these before merging, all done on the branch: (1) the never-retried Playwright list
  completed (three whole files, and single tests in twelve more after reading every spec for timing- or
  ordering-dependent security checks) and its guard reading test bodies, not only titles; (2) the vitest race tests
  set to `{ retry: 0 }`, with a guard test of their own; (3) earlier failures kept and shown, never hidden, and a
  resume refused after a never-retried test failed; the claim that an assembled pass is "as trustworthy as one clean
  run" withdrawn for the exact statement above; (4) the failed attempts' traces kept and Playwright's own counts
  checked; (5) the resume tied to the commit, the secrets scan and the advisories never carried; (6) the whole
  environment counted, but for a short documented list; (7) the rule that a run whose checkout changes keeps nothing
  more tested directly (`passKeeper`); (8) the known issue below dated in the roadmap; (9) vitest's records named from
  the repo root. Where this differs from the review's list: the two guard tests are backstops matching patterns, not a
  definition; the key-export tests in `linking` and `home-email` are never retried, as asked, though their
  `guardedClick` only waits the guard out and checks the key, not the guard holding; a cargo failure (the contract
  crates' or a sandbox lane's) doesn't refuse a resume, since none of those tests is a never-retried race or timing
  check, and the failed step runs again in full on resume.
- **After PR 245's re-review (2026-12-08):** seven of nine points closed and the differences above accepted; the
  principle set then: a never-retried failure must never be resumable past, by the code, not the wording. Fixed: (1)
  a stopped Playwright step no longer loses its failures: the attempts file above, the SIGINT-first stop, and a stopped
  step with no readable result refuses a resume; (2) a failure that refuses a resume survives a plain `--full` or a
  refused resume that fails elsewhere, until one run passes every step by itself (tested over three runs); (3) a
  checkout change mid-run rewrites the record without passes and with a refusing failure; (4) the vitest race guard
  also flags `Promise.all`/`allSettled`/`race` over promises a test started first, matches its list by whole titles,
  and reads a title on the line after `it(`; it found `session-use` "holds a second request for the same counter",
  `approval-window` "a second request while the window it opened is open" and `ethereum` "two at once: one
  sign-out", now `{ retry: 0 }`; (5) cast in the tools, `NoDefaultCurrentDirectoryInExePath` left out of the
  environment, where kept traces go. Added beyond the list, by the same principle: the unfinished-run mark (a run cut
  short by Ctrl-C, a crash or a kill refuses the next resume, since what failed in it is not known).
- **Known issue, dated 2026-12-08 in the roadmap**: the approval window `demo-gas-free.spec.ts:118` opens closed by
  itself within about a second, before it showed anything; to a person, the window flashes and the action doesn't
  happen. Not found; the next failure's kept trace is the lead.
- **2026-12-09, three flaky tests fixed at their cause** (branch `fix/instant-signin-flaky-tests`): the confirm route's
  rule 3 test (instant sign-in) built its boundary from a later clock read than the rows' on-chain time, so it was
  looser by the milliseconds between them and, on a busy machine, built a session the route rightly accepts. It now
  uses the rows' own time, tests the exact boundary both ways, and the route's `describe` is never retried: a security
  refusal that passes on its second try has let one through once. The route compares two stored times, with no clock
  of its own, so the flake was only ever the test's. The login relay's long-poll test no longer measures the wall
  clock: it sees the reader waiting before the write, and the write waking it. Twenty runs found a third in the same
  file: the per-IP rate limit test, run once per route, drew a random IP each time and failed when the two matched
  (1 in 250); each run now has its own.
- **2026-12-09, the unit tests' vitest workers follow the machine's load too** (branch `test/load-sensitive`, PR 280):
  eight tests failed or passed only on a retry at load averages of 30 to 180 on 16 cores, among them tests of 2 ms
  whose processes simply didn't run for 5 s. The unit stage runs 4 packages side by side, each with vitest's own
  number of workers (the cores less one: 60 processes on 16 cores). Now, as for Playwright: up to half the cores busy
  nothing changes; from there to every core busy each package's workers fall in step, to 2 (`unitWorkers`); the header
  says what it chose, and `HANA_TEST_WORKERS=<n>` sets it outright. The number reaches vitest through
  `scripts/vitest-retry.mjs` (its `maxWorkers`), on the unit steps only, and only under verify; it is no part of a
  step's fingerprint, so a pass carries across loads. What runs is unchanged: the same packages, commands and tests,
  fewer at a time. The packages side by side stay at 4. After PR 280's review (same day): never more than vitest's
  own number either, so a 1- or 2-core machine keeps its 1 rather than the floor of 2.
- **2026-12-09, a test that passed only on its retry is named with its failed try's error** (branch
  `test/load-sensitive-3`): two such tests in PR 282's verify left nothing to go on but their names. vitest keeps a
  retried test's errors, so the reporter now prints and keeps the first line (`(the failed try: …)`, `error` in the
  file). The two: the console's label cancel counted one audit row, but the API's shared budget (30 statements a
  second across orgs) had refused the cancel once, `postAs` tried again, and the refusal is audited too (reproduced by
  spending the budget first); verify's stop test waited out a real 1.5 s grace beside two child processes, and now
  fires the grace itself (`after`, a stand-in for the timer: what verify does is unchanged).
- Address impact: **none.** Nothing here changes a path, a key or a contract's code.

