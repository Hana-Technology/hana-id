### D989. `pnpm deploy:prepare <env>` and `pnpm deploy:migrate <env>`: the database part of a deploy as two commands a person runs, one that only reads and one that changes the databases after the env name is typed; secrets and the contract stay separate, deliberate steps
- Date 2026-12-09 · Status: **asked for by the Tech Lead on 2026-12-09** ("yes build simpler deploy commands", to the
  sketch below); the details below **decided while building**, for the Tech Lead's review in the PR · Built:
  `scripts/deploy-prepare.ts`, `scripts/deploy-migrate.ts`, `scripts/lib/deploy-prepare.ts`; in
  `scripts/lib/deploy-env.ts` the shared checks name the command in the testnet refusal, the verify lines are one
  function, the question is shared, a run with no answer says why, and the deploy tag's commands are printed after a
  pass; root `deploy:prepare` and `deploy:migrate`; tests `scripts/test/deploy-prepare.test.ts` and new cases in
  `scripts/test/deploy-env.test.ts` · Docs: `operations.md` ("Simpler deploy", "One-command deploy"), `roadmap.md`,
  `README.md` (the docs index's `operations.md` row), `CLAUDE.md` (Commands) · Relates to D958 (`deploy:env`), D916 and
  D924 (`ledger-check`), D73 (`usage-migrate`), D974 (the app-name check), D415 (secrets never automated) · Number
  note: D988 was the highest on `next` @ `28fe6584` and on every `refs/remotes/origin` ref on 2026-12-09; the open
  branch `feat/evm-preview-window` may add a dated line under D976, not a new number.
- Context: the sandbox-dev deploy of 2026-12-09 took about fifteen hand-run commands before `deploy:env` (an app-name
  check, `usage-migrate` twice, a new Worker secret, a Time Travel bookmark, the ledger snapshot, the D1's migration
  list and apply, the ledger comparison, then `deploy:env --dry-run` and `deploy:env`). The Tech Lead asked for fewer
  and approved this sketch: (1) one "prepare" command that does the read-only work in one go and prints one summary to
  approve; (2) one "apply" command that runs the database steps and then the comparison, and stops unless the verdict
  is `identical`; (3) the deploy stays `deploy:env`, which already prints its plan and asks for the env name; secrets
  stay a separate, deliberate step; the person still approves at each point where something changes.
- **What `deploy:prepare` does**: `deploy:env`'s own checks (testnet only, a clean tree, a deployable commit, a
  recorded `verify --full` pass), then reads, in order: the app names the naming rule hides; every database's waiting
  migrations (the Neon usage ledger and the API's, issuer's, console's and watchdog's D1, as `deploy:env`'s
  pre-flight); a Time Travel bookmark of each D1 with migrations waiting; the ledger snapshot when the API's D1 has
  some. One summary, a small record (`.secrets/<env>/deploy-prepare.json`, 0600, no secret: commit, time, waiting
  lists, bookmarks, the snapshot's path) and the exact next command. It changes nothing on the env.
- **What `deploy:migrate` does**: applies exactly the record's list (the ledger, then each D1 in `deploy-check`'s order),
  then `ledger-check compare` against its own snapshot taken just before the change. It refuses without a record of
  this env and this commit, made within 30 minutes, whose list the databases still show exactly; it asks for the env
  name to be typed (`--yes` skips it; without a terminal and without `--yes` it refuses before reading anything); after
  the answer it checks the age and the checkout again; just before each database it checks the checkout (HEAD, nothing
  uncommitted or untracked) and that database's list against the approved one, and after it holds what was applied
  (wrangler's own "Migrations to be applied" table, `usage-migrate`'s `applied` lines) to the approved list. It stops
  at the first failure, naming what changed, what may be partly changed and what didn't, and never goes on to the next
  database. Unless the comparison reads `identical` it stops with exit 1: `kept` with a plain message (what it means,
  what to check, the next command if the rows are the env's own writes) and no restore command, anything else loudly
  with each restore command. `--dry-run` runs nothing.
- **What neither does**: upload a secret, deploy a Worker or a contract, push a tag, or run a migration's own extra
  checks (an event count, a query that must answer no rows): where a migration's section lists them, they are run by
  hand around `deploy:migrate`.
- **Why secrets stay manual**: D415 (secrets and keys are never automated), and a new secret is a decision about a
  value a person makes and backs up offline. `deploy:prepare` names them instead (below, "the two follow-ups").
- **Why the typed confirmation stays**: it is the one point where a person says "this env, now" before something
  changes; with two commands that change things (the databases, then the Workers) it is asked twice, once each, and
  the summary the person read is the plan the command then follows.
- **Decided while building**: (1) **30 minutes** for a record (`PREPARE_MAX_AGE_MS`): the summary, the bookmark and the
  snapshot describe the databases at that moment, the API keeps writing, and preparing again takes a minute; it is
  checked again after the answer, since the question can wait. (2) **Fresh bookmarks and a fresh ledger snapshot**:
  `deploy:migrate` takes its own ledger snapshot and then reads a new bookmark of each D1 just before the first change,
  so a restore loses only what was written during it and the comparison rarely reads `kept`; `deploy:prepare`'s are
  shown for the approval. Snapshot first, then bookmarks (changed after PR 264's re-check at `ce1823bf`, 2026-12-09;
  bookmarks came first before): the order of the "Ledger rebuild" runbook's step 4, so a restore to a bookmark brings
  back everything the snapshot saw; a failure of either still changes nothing. (3) **The snapshot and the
  comparison only when the API's D1 changes**: they read the API's ledger tables; a comparison when only another
  database changed could only stop the run on rows the API wrote meanwhile. (4) **No `--skip-verify-check`** in either
  command: database changes go ahead only on a recorded full check; the hand steps remain for an exception. (5) **A
  D1 step passes only when wrangler's own table lists exactly the approved files and the list read again shows nothing
  waiting**, besides exit 0 and no `❌` (wrangler applies every unrecorded file in the folder at run time): wrangler 4.151.1
  exits 0 when its question is answered "no" and marks a failed file `❌` without always failing; its own question is
  answered by the typed env name (`CI=1`). When wrangler says `No migrations to apply!` although the list read just
  before showed the approved files (another run applied them in between), it stops with that reason, not "changed
  beyond the approved list", says what the list reads now and keeps that D1's restore command, so the operator looks
  (added after PR 264's re-check, 2026-12-09). (6) **`deploy:env` is unchanged in what it runs**: without `--dry-run` it
  already prints the whole plan before its question, so the separate dry run is optional and nothing was folded in;
  after a pass it prints the day's `git tag -a <env>-<yyyy-mm-dd> <commit> -m "<env>: …"` and `git push origin …`
  for the person (it tags nothing); a run whose question reads no answer now says to run it in your own terminal or
  pass `--yes`.
- **2026-12-09, after PR 264's review** (at `a6f390c1`, "ready after changes"; each with tests): H1, a migration the
  operator never saw could be applied (a file added, or a `git pull`, while the question waited, applied with the
  rest): now the checkout and each database's list are checked just before it, and what was applied is held to the
  approved list. M2, the age checked again after the answer. M3, `kept` (the runbook's "go on" verdict) got its own
  plain stop without restore commands, and `deploy:migrate` takes its own snapshot just before the change to make it
  rare. Low: the fakes now print what the real tools printed on sandbox-dev (wrangler's tables, its question answered
  by itself under CI, the text bookmark line, the comparison's after-0027 verdict), the real runner decodes its output
  once (a character split across chunks), `deploy:migrate` prints `deploy:env`'s notes and contract warning, and the
  watchdog's D1 on its own Cloudflare account is documented (the run stops before any change; by hand there).
- **2026-12-09, the two follow-ups the review and the coordinator agreed** (a separate commit on the PR, **pending the
  Tech Lead's yes**; dropping it leaves the rest whole): (a) **secrets by name only**: `workerSecretNames` in
  `scripts/lib/env-secrets.ts` lists each Worker's secrets for this build (name, required or optional, what an
  optional one is for) without reading any file, held by a test to `env-secrets`' inventory of an empty `.secrets`
  folder for five manifests; `deploy:prepare` compares it with each deployed Worker's `wrangler secret list` names and
  shows `MISSING on the deployed <worker> Worker: <NAME>` (also as a warning before the next command), `optional, not
  set: api FINGERPRINT_SALT_KEY (needed for: instant sign-in)`, or `not checked: <worker>: …`. Decided: an optional
  secret not set is shown, not warned about (nothing breaks without it; its feature's section says when to set it);
  the identity key counts in either slot; a missing secret doesn't stop prepare or remove the record. (b)
  **`deploy:env` refuses without a terminal and without `--yes`**, after printing its plan (the useful part) and before
  anything runs; before, the question read no answer and the run stopped. Address impact: none.
- Rejected: one command for migrations and the deploy together (two typed confirmations, each before its own kind of
  change, were the sketch the Tech Lead approved); uploading secrets from `deploy:migrate` (D415).
- Address impact: **none.** Nothing here changes a path, a key, the derivation or a contract.
- 2026-12-09, **the Tech Lead kept the two additions of `ce1823bf`** ("2. OK"): the names-only report of missing
  secrets (it warns, never blocks, and reads no value) and `deploy:env` refusing up front when it has no terminal and
  no `--yes`.
- 2026-12-09, **the manifest names sandbox-dev's main Cloudflare account** (the Tech Lead: "yes"; branch
  `feat/manifest-cloudflare-account`). The day's second deploy (`develop` @ `f858999307e5`) passed every deploy but
  its final check failed on the admin Worker: the Tech Lead's wrangler login now sees two Cloudflare accounts, and
  `wrangler deployments status` stopped with "Available accounts are…". It passed after `--from check` with the account
  named by hand. Decided: `envs/sandbox-dev.json` records `cloudflare.accountId` (the main account's id, not a secret),
  and every script that runs wrangler for the API's account gives it `CLOUDFLARE_ACCOUNT_ID` from the manifest:
  `deploy:prepare`, `deploy:migrate`, `deploy:env` (each step on that account), `deploy-check` (the admin read, the
  `--d1` lists, the API's secret names, `--usage-binding`), `env-secrets`, the admin CLI's `--remote` reads,
  `check-instant-signin --d1` and the key commands (`identity-key`, `identity-kms`, `vault-kek`, `email-issuer`,
  `usage-setup user-id-key`). The watchdog's commands keep the watchdog's own account (D86). A shell
  `CLOUDFLARE_ACCOUNT_ID` naming another account is refused with a plain message that names only the manifest's
  account, never silently overridden either way. A manifest without the id behaves as before. The generated configs
  already wrote the id as `account_id` (D404); with it in the manifest they now do for sandbox-dev (re-run the gens).
  - **The watchdog's shared account said out loud**: sandbox-dev's watchdog runs on the same account (D125), which D86's
    rule (the two ids must differ) would now refuse. A new optional `watchdog.cloudflare.sameAccountAsApi: true` allows
    equal ids. The schema refuses it off testnet and when the ids differ; `watchdog gen` refuses it outside
    `local*`/`sandbox*` envs; a test keeps it to `sandbox-dev.json`. D86 is unchanged for every other env. Rejected: an
    exception by env name in the schema (tests rename the manifest), dropping D86's check.
  - **The parked Slack channel is not a blocker**: the watchdog's `SLACK_WEBHOOK_URL` is optional in `env-secrets` and
    in `deploy:prepare`'s names-only list. When it is missing, `deploy:prepare` shows `not set: the Slack alert channel
    is off (watchdog SLACK_WEBHOOK_URL; not needed to deploy)` instead of a `MISSING` warning; `env-secrets` uploads the
    rest. The watchdog's other secrets stay required (it pages, emails and pings its heartbeat with them).
  - **After PR 273's review** (at `592fc573`, "ready after changes"; each with tests): (1) the watchdog's commands
    name `watchdog.cloudflare.accountId` too (its gen, D1 list, bookmark, apply, deploy, check and secret uploads):
    `wrangler d1 migrations list --remote` asks the login which account before it reads the config's `account_id`, so
    the config alone failed on a login that sees two accounts. Decided: each command checks the shell's
    `CLOUDFLARE_ACCOUNT_ID` against its own account, so a run on both accounts (when they differ) needs it unset, and a
    watchdog-only run (`deploy-check --only watchdog`, `env-secrets --worker watchdog`) accepts the watchdog's account
    and refuses any other. (2) Before the first secret upload to a Worker on a named account, the secret commands list
    its secret names there (names only) and refuse "no Worker <name> on account <id>: wrong … cloudflare.accountId?":
    `wrangler secret put` without a terminal would make a draft Worker on a wrong account and report success.
    `--new-worker` allows a Worker not deployed there yet (a new env, an account move), given on purpose. (3) The account and that check come before any key
    file or manifest edit in `vault-kek`, `identity-key`, `email-issuer` and `usage-setup`. (4) `secrets <env> check`
    shows a missing Slack webhook as optional, as `env-secrets` and `deploy:prepare` do. (5) `watchdog gen` needs
    `cloudflare.accountId` outside `local*`/`sandbox*` envs, so D86 can always be checked; no committed manifest is
    affected (sandbox-dev names it).
  - **After PR 273's re-check** (2026-12-09, at `f9ea2cea`; each with tests): (1) the Worker check says "no Worker on
    this account" only when wrangler says `Worker "<name>" not found` (its words in wrangler 4.151.1, matched in colour
    or plain), and then says to check the id first (`wrangler whoami`) and to use `--new-worker` only for a Worker
    really not deployed there yet. Any other failure says "couldn't check (login or network?)", refuses, and doesn't
    mention `--new-worker`. Both show wrangler's last lines with colour codes, credential-looking lines (a header, a
    token, a key) and long opaque strings taken out. (2) `vault-kek`, `identity-key`, `email-issuer put` and
    `usage-setup user-id-key` first check the Worker's generated `wrangler.jsonc` pins the manifest's account (the
    `env-secrets` rule, now shared), even with `--new-worker`: wrangler prefers the config's `account_id` to
    `CLOUDFLARE_ACCOUNT_ID`, so a config generated before the id changed would check and upload on the old account.
    (3) The hand commands the playbooks and `near-relay-keys` print that pipe a secret to an already-deployed Worker
    start with `wrangler secret list --name <worker> >/dev/null &&`, run in the same app folder (so on the account its
    config names); first uploads before a Worker's first deploy keep the plain form. (4) With no API account in the
    manifest and the watchdog on its own, `deploy:env` and `deploy:prepare` refuse a shell `CLOUDFLARE_ACCOUNT_ID` and
    say to name `cloudflare.accountId` in `envs/<env>.json`; the runbook no longer says to set the shell's value for a
    login with several accounts.
  - Address impact: **none.** Nothing here changes a path, a key, the derivation or a contract.

Superseded by: D1050: on testnet envs `pnpm deploy:all <env>` asks one confirmation, a code bound to the plan it showed, for the database changes and the Workers together (the Tech Lead, 2026-12-14); production envs keep the two (`deployConfirmations`), and `deploy:env` now makes and pushes the deploy tag (was: D989's rejection of one command for migrations and the deploy, two typed confirmations, the tag's commands printed only)
