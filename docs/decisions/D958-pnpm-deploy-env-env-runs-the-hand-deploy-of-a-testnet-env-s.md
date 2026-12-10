### D958. `pnpm deploy:env <env>` runs the hand deploy of a testnet env's Workers as one command, run by a person: the same commands in the same order, the deploys on the terminal, a pre-flight that changes nothing that matters and stops before the first deploy when a migration is pending, a recorded `verify --full` pass required, migrations, contracts and secrets left manual
- Date 2026-12-03 · Status: **asked for and approved by the Tech Lead 2026-12-03** ("can deploying be one script
  instead of about 20 commands?"); the design below **decided while building**, for the Tech Lead's review in the PR
  · Built: `scripts/deploy-env.ts`, `scripts/lib/deploy-env.ts`, `scripts/verify-stamp.mjs` (+ `.d.mts`), the record
  in `scripts/verify.mjs`, the gens' status lines in one module (`packages/env/src/gen-report.ts`, used by
  `apps/*/scripts/gen-wrangler.ts`), the manifest's `near.demoStampsPublishableKey` (`packages/env/src/schema.ts`,
  `envs/sandbox-dev.json`), root `deploy:env`; tests `scripts/test/deploy-env.test.ts`,
  `scripts/test/verify-stamp.test.ts`, `packages/env/src/near.test.ts` · Docs: `operations.md` ("One-command deploy",
  "CI and git", "Hosted stamps demo" step 7), `go-live-after-freeze.md` (a dated note, phase 3, 4.13), `roadmap.md`,
  `README.md`, `envs/README.md`, `CLAUDE.md` · Relates to D384, D406, D413, D415, D885, D931, D950 · Number note: D951
  was taken by the then open branch `feat/staff-directory-rate-limit` (merged since) and D957 was the highest on
  `next` @ `f93c085c`, so this is D958.
- Context: every deploy of sandbox-dev is typed by hand from the main checkout: install, seven gens, ten deploys in a
  fixed order, three checks (D950's order), each with texts to watch for. A missed step leaves the env on mixed
  commits; a missed "placeholder" or ": off" deploys a Worker without its database or ledger binding.
- Decision:
  1. **One command, the same commands.** `corepack pnpm deploy:env <env>` runs exactly the hand procedure's commands
     (`gen` and `run deploy` of each app, never a raw `wrangler deploy` of its own; each argv without a shell), in
     D950's order, showing each command's output and keeping it in a log folder, and stops at the first failure.
     Run from the checkout that holds the env's generated (gitignored) configs: in a fresh clone the gens write
     placeholders and the run stops there. Between the gens and the first deploy it runs a pre-flight that changes
     nothing that matters (`wrangler d1 migrations list --remote` creates an empty `d1_migrations` table on a database
     without one; nothing else writes): the tree still clean; `deploy-check <env> --skip-head` (the rollback point,
     information only); `wrangler d1 migrations list <db> --remote` for each D1 (as `deploy-check --d1`);
     `usage-migrate <env>` without `--yes` (it lists only); `deploy-check <env> --only near-reviewed` (D885, before the
     pages). Then the three checks of the hand procedure. A failure prints the failed step, what this run deployed (the
     env is then on mixed commits), the failed deploy step as **may be partly deployed** (in the rollback list too;
     for pages, the vault may be live), the command to resume (`--from` / `--only`) and the rollback pointer.
     "Nothing was deployed" is said only when no deploy step started.
  1a. **The deploys run on the terminal** (PR 188's review, H1). wrangler 4.151.1 asks before it overwrites
     dashboard-edited vars or bindings or a gradual rollout, but only when stdin and stdout are both terminals
     (`isInteractive()`); otherwise `confirm` returns its fallback, `true`, and the deploy goes on with exit 0. With
     the output piped, as first built, those questions would have answered themselves. So each deploy step runs on
     macOS as `script -q <log> <argv…>` (BSD script: a pseudo-terminal of its own, everything shown and copied to the
     step's log, made 0600 first, script's exit status the command's; the log is read back), and elsewhere with the
     terminal inherited and judged by exit status only (the wrapper's refusals exit 1). The other steps ask nothing
     (no wrangler question in the gens, the reads or the checks) and stay piped. Rejected: a pty library (a native
     dependency for one script); `--yes`-style flags to wrangler (there is none for these questions, and answering
     them is the point).
  1c. **A deploy counts only with wrangler's own evidence** (PR 188's second review). Answering "no" to those
     questions stops wrangler **with exit 0** (4.151.1: the dashboard-change questions return `aborted` before the
     upload; the gradual-rollout one prints `Aborting deploy...` and returns; Ctrl-D, which a run without a terminal
     sends, counts as "no"). On the demo or stamps site, which `deploy-check` doesn't read, the run would have ended
     OK. So, from the step's log, a deploy step needs `Current Version ID:` (what `deploy()` prints after the upload
     and the triggers) once per `wrangler deploy` it runs, twice for pages, and fails on `Aborting deploy` or `Deploy
     refused`; a step failing this way is "may be partly deployed" like any failed deploy. Without `script` the log
     isn't there: such steps pass on their exit status and the summary says plainly, for each, that a declined
     question can't be detected there.
  1b. **The checkout is checked before every deploy and check** (H1's neighbour, M1): HEAD must still be the planned
     commit and the tree clean, else the step fails before it starts; once more after the last step, so `OK` names
     the commit every step ran on.
  2. **Refusals before anything runs:** a manifest that is missing, not `testnet` (read from the raw file before the
     schema and again after it, so a schema that one day admits mainnet doesn't let it deploy there) or refused by the
     schema; a `local*` env; a dirty tree; `CLOUDFLARE_ENV` or `WRANGLER_CI_OVERRIDE_NAME` set (as the deploy wrapper,
     D931); no recorded full verify pass. The plan names (never the values of) `HANA_STAMPS_ORIGIN`, `HANA_DEMO_ORIGIN`,
     `HANA_DEMO_PUBLISHABLE_KEY`, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` when set in the shell.
  3. **The commit rule:** HEAD must be the commit `origin/develop` points at (as of the person's last `git fetch`: the
     script doesn't fetch) or a commit tagged `<env>-YYYY-MM-DD` (the deploy tags since go-live 1.3, D940, D950). Why:
     `develop` is the deploy branch and every recorded deploy was its head or a tag on it; a tag lets a deploy of a
     tagged commit go ahead after `develop` moved on (a re-run after a stop, a rollback by redeploy).
  4. **The verify record:** `scripts/verify.mjs` writes `.git/hana-verify/full-<tree>.json` after a `--full` pass that
     started and ended on a clean tree with HEAD unmoved; `deploy:env` requires one for HEAD's tree, at most 7 days
     old. Keyed by tree, not commit: the same tree is the same code (D950: the pass on PR 176's head counted for the
     merge commits). In git's common folder: outside the working tree, never committed, shared by every worktree.
     The record lists the steps that run skipped (a missing Foundry or anvil, no change of theirs), and the plan shows
     them; a plain `verify` or `--quick` writes none. `--skip-verify-check "<reason>"` overrides it, printed as a
     warning before the question and in the summary. **A guard against forgetting, not a security boundary**: anyone
     can write the file.
  5. **Known refusal texts fail a step whatever its exit status:** `Deploy refused` (the deploy wrapper's refusals;
     they exit 1 today, `packages/env/src/local-build.ts`; read from a deploy's terminal log on macOS, else its exit
     status alone stops the run), and in a gen's output a placeholder D1 id and the rehearsal database line, and, for an
     env with a usage ledger (`usage`), `usage capture: off`, `feed and watcher: off` and the admin's gen without
     `feed and watcher: on` (the gens exit 0 with each). The gens print these lines from `@hana-id/env/gen-report` and
     the tests judge those very strings, so a reworded line can't slip past. In a check's output, a `FAIL:` line
     (deploy-check exits 1 with it). Gen texts are judged only in a gen's output: a build's may contain them
     harmlessly.
  6. **The stamps site's key comes from the manifest:** a new optional `near.demoStampsPublishableKey`, `pk_test_` only
     (core's publishable-key shape; a test keeps the two equal), only with `near.demoStamps`; sandbox-dev's is Stamp
     Trail's (`operations.md` "Hosted stamps demo"). Why there: it is public by design (shipped in the page), it
     belongs to the env like the stamps contract it goes with, and the manifest is reviewed; a required shell variable
     would be one more thing to type. `HANA_STAMPS_PUBLISHABLE_KEY` set in the shell to another key is refused, so
     there is one source. The demo keeps its own default key for sandbox-dev (`apps/demo/src/config.ts`).
  7. **Manual by design:** migrations (D1 and the Neon ledger), contract deploys and upgrades, secret uploads and key
     work, the Google redirect URIs, the hand checks, the deploy's record. A pending migration stops the run before
     the first deploy and names the files and the runbook. A `contracts/hana-signer` change since the env's previous
     deploy tag is a warning in the plan, not a stop: the script can't tell from the repository whether the upgrade was
     done.
  8. **Options:** `--dry-run` (the local checks, the plan and every command; runs nothing, not even the gens, which
     would overwrite the local configs; exits 1 when a real run would refuse), `--yes` (skip the one question: type
     the env name), `--from <step>`, `--only <step,…>`. Install, the gens and the pre-flight always run.
- Relation to D415: a step toward it, not it. It runs on the person's machine with their wrangler login: no CI, no
  token, no GitHub Environment. What it settles for D415's design: the order, the refusal texts and the pre-flight are
  code, with tests, that a pipeline can call later. D415's "stay manual" list is unchanged; the watchdog is deployed by
  the same person's login here, as by hand today (on sandbox-dev it shares the API's account, D125; on an env where it
  doesn't, the run leaves it out with `--only` and it is deployed by hand).
- Rejected: a shell script (no tests; the refusal texts and the resume logic need them); running migrations from it
  (their rehearsal, snapshot and bookmark are a person's judgement, D916, D924); fetching from GitHub inside the
  script (a person runs `git fetch` as before; the script reads only local refs); the stamps key as a required shell
  variable or hard-coded (see 6); gens in the dry run (they overwrite the local configs, which may be another env's).
- **Not tried against Cloudflare** (tested with a stand-in runner only; the first real run, by the Tech Lead on
  sandbox-dev, starts with `--dry-run`): a real wrangler deploy under `script -q` (tested with `node`: it sees a
  terminal, the exit status and the log come back) and a question of wrangler's answered there (the "no" paths and
  `Current Version ID:` are read from wrangler 4.151.1's source, not seen on a real run); the exact exit
  statuses and texts of wrangler's own failures (the script judges by exit status, its own wrappers' texts and `deploy-check`'s); the
  pre-flight's D1 lists and `usage-migrate` through this runner on the real accounts; a watchdog on its own account.
- **First real run, 2026-12-03** (added 2026-12-04): the Tech Lead ran `pnpm deploy:env sandbox-dev` on `develop` @
  `1a4d31f1` (PR 191); all 29 steps passed in 4 minutes 12 seconds, real wrangler deploys under `script -q`
  included, ending `OK: every piece of sandbox-dev runs 1a4d31f1ee65` (`operations.md` "What sandbox-dev runs").
  Lessons: it must run in the person's own terminal, since it asks for the env name; `verify --full` needed
  `HANA_E2E_PORT_BASE=7100` because other programs held the default ports. Still not seen on a real run: a wrangler
  question answered there, wrangler's real failure texts, a watchdog on its own account.
- **Not usable for the deploy of `develop` @ `0488016a`** (tag `sandbox-dev-2026-12-03`, prepared before this): the
  script and the verify record are on `next` until `next` is merged into `develop`; a deploy from a commit without
  them is done by hand as before.
- 2026-12-08: **second real run, on sandbox-dev** (the Tech Lead, `develop` @ `11f0c820`): all 29 steps passed in 4
  minutes 19 seconds, ending `OK: every piece of sandbox-dev runs 11f0c8208473`, after migrations 0036 to 0039 and a
  governed contract upgrade done by hand; the pre-flight found nothing pending (`operations.md` "What sandbox-dev
  runs"). What it showed: a deploy with migrations and a contract upgrade still takes about a dozen hand-run commands
  before this one, and `deploy-contract … --upgrade --skip-build` was run three times before the upgrade was due (it
  doesn't wait out `governance_delay_ms` plus its 10-second clock margin: it prints when the upgrade is executable and
  stops). The Tech Lead asked the same day to look at simplifying the deploy; that is an open item in `roadmap.md` ("A
  shorter deploy"), nothing decided here. Still not seen on a real run: the three things above.
- Address impact: **none.** Scripts, a manifest field the Workers don't read, docs; no contract, key, path or
  derivation change.

