### D950. sandbox-dev runs `develop` @ `6576104a9541` (tag `sandbox-dev-2026-12-02`) since 2026-12-02: every Worker and site, no database migration, the platform's per-IP limit (D943) deployed and the platform switch still off for every organisation; D941's one-click fix seen working on testnet
- Date 2026-12-02 · Status: **deployed** (the deploy: the Tech Lead, from the main checkout; this record: branch
  `chore/deploy-record-1202`, from `next` @ `a6ce7257`, docs only) · Follows D940 (the deploy before) · Relates to
  D885, D939, D941, D943, D946, D947, D948, D949 · Docs: `operations.md` ("What sandbox-dev runs", "Platform API
  (hot-DB migration 0032, D927)"'s gate, "Reviewed NEAR calls: adding one"), `go-live-after-freeze.md` (a dated note
  under the status), `architecture.md` ("Status of each part"), `security.md` (five platform headings' deploy tags),
  `README.md` · Where this record says "as reported", it is the Tech Lead's account of the day, not something the
  repository shows; the commits, tag, trees, PRs and the absence of migrations were checked from the repository.
- **What was deployed.** `develop` @ `6576104a9541ae2a3d5d6378f6b2f539d00ffcf3`, the merge of PR 173 (`next` @
  `a6ce7257` into `develop`), with the annotated tag `sandbox-dev-2026-12-02` on it. Every Worker and site runs it.
  What it adds to `0db0232781b3` (D940's deploy):
  - PR 168 (D940): the staff portal's display fixes (`h()` flattens nested lists: the playbook page's alert kinds,
    the Playbooks list, the release commands) and the scripts' `sslmode=verify-full` for node-postgres.
  - PR 169 (D941): a new NEAR account's first gasless request in one click (the stamps site's first-click fix).
  - PR 170 (D942): `pnpm verify` faster on the same checks (tooling only).
  - PR 171 (D943): the per-IP limit on `/v1/platform*` inside the API, the Rate Limiting bindings
    `PLATFORM_IP_LIMIT` (100 per 10 s) and `PLATFORM_REVOKE_IP_LIMIT` (20 per 10 s), both seen attached in the API
    deploy's output (as reported).
  - PR 172 (D944, D945): four chance test failures fixed at their cause, Home's top bar keeping its 20 px lines (a CSS
    fix), and the network's guide saying the platform API is "deployed on the test setup, not switched on".
  - PRs 174 and 175 (merged into `develop`, brought into `next` by PR 178): D946 (the two consoles' text one step
    larger), D947 (the staff Users screen lists the newest 25 on opening), and the staff portal's status-dot CSS rule
    (a long badge's dot keeps its circle when the text wraps).
  - PR 176 (D948): the partner console on `react-router` 7.18.5, for GHSA-7m2v-44vx-v55w and GHSA-x8j4-g9rr-8j87.
  No contract deployed (the only change under `contracts/` is an integration-test helper, D942), no change to
  `envs/sandbox-dev.json`, no wallet address changed.
- **What ran before it (the rollback point).** `deploy-check sandbox-dev --skip-head`, run by the Tech Lead before the
  deploy: every piece on `0db0232781b3`, the 2026-12-01 deploy (D940).
- **Databases: no migration.** The diff from `0db0232781b3` adds no migration file (no D1 and no Neon ledger
  migration). After the deploy, `deploy-check sandbox-dev --d1` reported every migration of the checkout applied for
  the API's, the email issuer's, the console's and the watchdog's D1. Nothing was applied, so no Time Travel restore
  point was needed.
- **The gate.** `pnpm verify --full` first failed on 2026-12-02 at "dependency advisories": the two react-router
  advisories above, published 2026-12-01. The Tech Lead chose to upgrade first rather than triage them (D948). `verify
  --full` then passed on PR 176's head `8f801ad7` (9 min 24 s, as reported). Its tree (`266ac008bdae`) is the same as
  `next` @ `a6ce7257` and `develop` @ `6576104a` (checked: all three commits have that tree), so it was not run again on
  the merge commits.
- **The order (the Tech Lead, as reported).** `gen` for the API, the console, the email issuer, the watchdog, the files
  Worker, the console sign-in and the staff (admin) portal: usage capture on, the feed and the watcher on, no
  placeholders. Then the deploys, in this order: the files Worker; the API (`/v1/health` showed build `6576104a9541`,
  `hotDb` 9); the vault and sign-in pages; the email issuer; the partner console; the console sign-in; the staff portal
  (its triggers `*/5` and `*/15`); the hosted demo; the stamps site; the watchdog. On sandbox-dev the watchdog is on
  the same Cloudflare account as the API, so it needed no separate login.
- **Checks after (as reported).** `deploy-check sandbox-dev --d1`: OK, every piece on `6576104a9541`.
  `deploy-check sandbox-dev --only watchdog --d1`: OK. `deploy-check sandbox-dev --only near-reviewed`: OK, on both
  providers: the stamps contract's code hash `9pjHDkQQ5j37cU8kiVcnebh22788f6vAkS5JAY1pSNvA` and the guestbook's
  `2cGY7mcQevAjB5nssu8VNYkkSiqSiSdimB98QYXbKJxb` (the reviewed ones, D885), 0 access keys each.
  `deploy-check --usage-binding` was **not** run this time.
- **By hand (the Tech Lead, 2026-12-02, as reported).**
  1. The stamps site, with a Google account that had never used it: the Arrival stamp collected on the **first**
     click. This is the testnet check D941 owed (its residual (d): "not reproduced on testnet itself"): the fix works
     on testnet.
  2. The partner console: the larger text (D946), links, tabs, and reloads of deep pages all fine (D948's router).
  3. The staff portal: Users opens with the newest 25 (D947); the playbook page shows its alert kinds properly (D940's
     fix); System status normal.
  4. The hosted demo and the Sodax sample site: sign-in and signing work.
  Earlier the same day, before the deploy: the staff portal's NEAR relay tile On, 29.7492 NEAR (already recorded
  under D940 and in `go-live-after-freeze.md` 5.3).
- **Also deployed today, outside this repository (for the record only).** A hosted copy of the Sodax wallet-kit demo
  from the sample repository, allowed on the test app "Sodax Demo" by a staff web-address proposal (as reported). Its
  address is kept out of this repository.
- **Still open after this deploy (not done).**
  - The live check that a caller can't choose the address the API counts (`cf-connecting-ip`, D943; `operations.md`
    "Platform API"), owed before the platform switch goes on for anyone. The per-IP limit itself is now deployed, which
    was stage 1 of D943's gate; the 110-request check in `operations.md` is not recorded here.
  - The platform switch stays **off** for every organisation.
  - The staff directory budget (500 identities an hour, 2 000 a day): the Tech Lead is reconsidering it after noticing
    that the list shown on opening the Users screen (D947) counts against it. A change is planned as D951; not decided
    in detail.
  - An EVM disconnect does not yet sign the user out: PR 177 (D949, SDK 0.5.1) is open, not merged, not deployed.
  - The dependency triage entries expire 2026-12-31 (D939); `verify --full` fails from 2027-01-01 until they are
    reviewed.
  - From D940, still to do: the go-live checklist's phase 4 (gas sponsorship) and phase 5's 5.1, 5.2 (CI), 5.4 (the
    email budget), 5.5 (the hackathon docs) and 5.6 (the first week); the Firefox ESR check.
- **Docs fixed in this branch.** `security.md` still tagged five platform sections "built, not deployed" (D919, D925,
  D929, D930, D931), although their code runs on sandbox-dev since 2026-12-01 (D940): the tags now say so. No security
  claim changed.
- Address impact: **none.** A record and docs; no contract, key, path or derivation change.

