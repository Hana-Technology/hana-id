### D940. sandbox-dev runs `develop` @ `0db0232781b3` (tag `sandbox-dev-2026-12-01`) since 2026-12-01: every Worker and site, Neon ledger 0009 to 0011, API D1 0022 to 0035, console D1 0004 to 0007, switches off; current release Firefox has `location.ancestorOrigins`; the Home history test can't collide with its own random part; the admin's `h()` flattens nested children; the scripts ask node-postgres for `sslmode=verify-full`

- Date 2026-12-01 · Status: **deployed** (the deploy: the Tech Lead, from the main checkout, following the local deploy
  list of 2026-12-01 and `go-live-after-freeze.md` phases 1 to 3); the fixes **built** on `chore/post-deploy-1201`
  (from `next`, with `develop`'s merge commit merged in), not merged, not deployed · Relates to D152, D872, D885,
  D916, D924, D934, D939 · Docs: `operations.md` ("What sandbox-dev runs", "Reviewed NEAR calls: adding one"'s last
  check, "Usage ledger (Neon, batch C)"), `go-live-after-freeze.md` (phases 0.10 and 1 to 3 marked done),
  `architecture.md` (the status of each part), `security.md`, `integration.md`, `platform-guide.md` (Firefox),
  `README.md` · Built: `apps/e2e/tests/home.spec.ts`; `apps/admin/public/app.js`, `apps/admin/test-spa/playbooks.test.ts`;
  `scripts/lib/usage-migrate.ts` (`verifyFullTls`), its five callers, `scripts/test/usage-migrate.test.ts`
- **What was deployed.** PR 167 (`next` into `develop`) merged on 2026-12-01 as `0db0232781b3`, ending the freeze on
  `develop` (the judging freeze since 2026-11-15, D921); tag `sandbox-dev-2026-12-01` (annotated) on it. Every
  Worker and site of sandbox-dev now runs that build: the API, the vault and sign-in pages, the email issuer, the
  partner console, the console sign-in, the files Worker, the admin portal, the watchdog, the hosted demo and the stamps
  site. `deploy-check sandbox-dev --d1`: OK. No contract was deployed and no wallet address changed (derivation
  unchanged; the contracts are those of `develop` before).
- **What ran before it (the rollback point).** `deploy-check sandbox-dev --skip-head` and `--only watchdog` read
  `f9c82e44e5d6` on every stamped piece and the watchdog (`develop`, PR 63, 2026-11-13), not `7243d2af` as D924's
  note assumed: `7243d2af` (PR 64) only rotated the hosted demo's key, and the demo and stamps sites aren't stamped.
- **Databases.** The Neon ledger: `0009_evm_sponsored.sql`, `0010_near_relayed.sql`, `0011_home_link_cancels.sql`
  ("up to date (11 applied)"). The API's D1: the thirteen files `0022` to `0028` and `0030` to `0035` (there is no
  `0029`) in one `migrations apply`, between one `ledger-check` snapshot and one comparison: **Verdict: identical**
  (32 `app_changes`, 6 `guarded_changes`, 0 `security_events`). The console's D1: `0004` to `0007`. A Time Travel
  restore point was noted right before each D1 apply (07:05 UTC for the API's, 07:06 UTC for the console's); the
  bookmarks are kept locally only, and D1 keeps them 7 days.
- **Before it.** Neon's monthly allowance had reset (D872) and December's retention run had finished `ok` (it starts
  01:00 UTC on the 1st). The runbook's scratch-copy rehearsal (D916; go-live 0.10) was done the same day on
  Cloudflare: export, load into a scratch D1, snapshot, apply the thirteen, `Verdict: identical`, a Time Travel restore,
  `Verdict: migration 0027 is not applied`, apply again, `Verdict: identical`, the scratch database deleted. That was
  the first Time Travel restore ever done (D152, D916): it works as the runbook says. After the deploy the export (the
  scratch copy of the database on the Tech Lead's machine) was deleted and the rehearsal folder removed (2026-12-01).
- **The gate.** `verify --full` passed every step on `4dfd6203` (PR 166's head, D939), the same tree as the deployed
  commit. The final gate on the merged commit had Playwright at 787 passed and 1 failed: `[firefox]
  tests/home.spec.ts:274`, which asserted that Home's history marker doesn't contain `s1` while the marker's random
  16-character part happened to be `XAs1a35QrHgmHpAI`. A chance collision inside the test (about 1 in 270 a run: 15
  places for a 2-character text among 64 characters), not the product; it passed 5 of 5 on rerun. **The Tech Lead
  decided to continue (2026-12-01).** Fixed below (a).
- **By hand.** The three live demos (the stamps site, the hosted demo, the Sodax sample site) were checked before and
  after the deploy and worked both times. The stamps site needed a second click to collect a stamp for a brand-new
  account, before and after alike: not a regression, fixed separately (not on this branch).
- **The reviewed NEAR contracts (D885), on chain.** `check-reviewed-near sandbox-dev`, run by the Tech Lead before the
  pages deploy (read-only), passed: both accounts locked (0 access keys), the reviewed code hashes on both endpoints,
  no global contract; the output is D885's "Last on-chain check" (and `operations.md`).
- **Switches that shipped off and stay off:** the platform switch for every organisation (it also waits for the
  Cloudflare rate-limiting rule on `/v1/platform*`, `operations.md` "Platform API (hot-DB migration 0032, D927)"),
  the shared-wallet mark (Sodax's test wallet not marked), partner labels and gas sponsorship (no manifest block).
- **Firefox (D934's open point 2, after the review).** The Tech Lead confirmed on 2026-12-01 that Firefox 161.0
  (aarch64, macOS), a current release, reports `'ancestorOrigins' in location` as `true`. So current release Firefox
  names the partner's page and refuses a frame-only widget framed by its own address, as Chromium and WebKit do; the
  "Shown inside another page" fallback and the residual (any script on the widget's own address defeats frame-only
  with one inner frame) apply only to browsers without it: older Firefox releases, and Firefox ESR until checked (not
  checked). The residual stays documented. Docs changed: `security.md`, `architecture.md`, `integration.md`,
  `platform-guide.md` (its code block unchanged; it names no internal document).
- **Follow-ups found on the day, and what this branch does.**
  - ) **The Home history test's own collision.** `home.spec.ts` "Back and Forward move between Home's views …" keeps
    the marker's exact shape check (`home:` + 16 random characters + `:1`), which is the guarantee that no scope id,
    name, address or Support ID is in it, and drops the loop of values looked for in it (they could only ever meet the
    random part); it adds: opening a different view ("Devices and auto-approve") gives the very same marker, so the
    random part is the sign-in's, not the view's. Passed 9 of 9 (three runs on each of the three browsers). Scanned
    every e2e spec for the same pattern (a short literal asserted absent from text with a random part): no other case
    can collide. Checked and safe: `demo.spec.ts:87` (`eyJ` in the diagnostics: its random parts are uppercase base32,
    hex and the Support ID's alphabet, none can spell it), `stamps.spec.ts:94` (`\bevm\b` over the page's text and
    attributes: NEAR accounts are hex), `home-sign-ins.spec.ts:251` (`@`), `identity.spec.ts:75` (`"d"`),
    `shared-wallet.spec.ts` and `platform-screens.spec.ts` (words of 6 or more letters, about 1 in 10^9 a place).
  - (b) **The admin portal's "Alert kinds: ,[object HTMLElement], …".** `h()` flattened its children one level, and
    three places handed it arrays of arrays of elements, which the browser turned into text: the playbook page's
    header (every playbook with alert kinds: 29 of the 68, "The watchdog is partly blind or mute" among them), the
    Playbooks list's "Alert kinds" column, and the Pending upgrades page's release commands (the build and diff
    commands of a published release). Found by loading every page of the admin's local preview (121 pages) in
    Chromium with `h()` instrumented. Fixed both ways: `h()` flattens to any depth (the class of mistake can't
    recur), and the three places pass flat lists (`codeList`, a spread). No template string or `.join` over
    elements exists in the SPA (every `.join` joins strings). Tests: `test-spa/playbooks.test.ts` (each playbook's
    header names exactly its kinds, as text and `code` elements; the list's column; the release commands as two
    command blocks; `h()` with nested children; no "[object" and no markup in the page text, since happy-dom
    stringifies an element as its markup). Failed on the old file, pass on the new.
  - (c) **pg's SSL-mode warning in `usage-migrate`.** node-postgres 8 printed "SECURITY WARNING: The SSL modes
    'prefer', 'require', and 'verify-ca' are treated as aliases for 'verify-full'" (pg 9 will give them libpq's
    weaker meaning). The scripts' five Postgres connections (`usage-migrate`, `usage-setup`, `ledger-check`,
    `uid-erase`, `admin … support:lookup`) now hand pg the URL through `verifyFullTls`, which writes
    `sslmode=verify-full` for those three modes and leaves anything else alone: the same check pg makes today
    (certificate and host name), said explicitly, so it survives pg 9. The URL files and the URLs `usage-setup` writes
    (Hyperdrive reads them) keep `sslmode=require`; the Workers' connections go through Hyperdrive and are unchanged.
    A repeated `sslmode` counts by its last value, as pg reads it, and a rewrite leaves exactly one; `disable` last is
    left alone, so TLS is never weakened. `redact` removes both forms of the URL (as on file and as handed to pg).
    Tests: the mapping, both orders of a repeated `sslmode` (and pg's own TLS settings for each, before and after),
    node-postgres reading the same user, password (with escaped characters), host, port, database and TLS settings
    from both URLs, both forms redacted, and a process per URL showing `require` warns and the rewritten URL doesn't
    (pg is only ever loaded in those processes, warnings off, so the test prints no warning).
  - **The watchdog's long-open "Alert channel not configured: slack" and the admin's "Check config: alert" line**
    (read from the code; no change). The `config` check reads `alert` on a run exactly when that run raises one of
    four condition kinds: `channel_not_configured` (one alert per channel: `pager`, `slack`, `email`, `heartbeat`; a
    channel counts as configured when its secret is set, Slack's is `SLACK_WEBHOOK_URL`), `watchdog_key_missing`,
    `pins_invalid` (email, exit, identity, identity without an issuer) or `wrong_network` (`apps/watchdog/src/run.ts`:
    `condition()` marks the kind's check `alert`, and `checks.ts` gives those four kinds the check `config`). The
    relayer thresholds' and the pins' parse problems only add text after "alert:", never the state. So when the open
    alerts list `channel_not_configured:slack` and none of the other three kinds, the line is explained entirely by the
    missing Slack setting, and setting `SLACK_WEBHOOK_URL` on the watchdog (playbook "The watchdog is partly blind or
    mute") clears both at the next run. Whether only that alert is open on sandbox-dev is for the admin portal's open
    alerts to show (not read here: no remote read).
- **Still to do (not on this branch).** The go-live checklist's phase 4 (gas sponsorship) and phase 5: CI on (5.1,
  5.2, the Tech Lead's choice), 5.3's check after the deploy (the System status page's NEAR relay tile On, the relay
  account holding at least 10 NEAR: not recorded, so still owed; done since, see the next point; the limits themselves
  went out with the deploy), the email budget (5.4), the hackathon docs' refresh (5.5: the README's judge steps,
  `hackathon-demo-script.md`, `hackathon.md`, `hackathon-public-checklist.md` step 9, "Hosted stamps demo"'s asides),
  the first week's watching (5.6); a per-IP flood limit before any organisation's platform switch (on the day, the
  Cloudflare zone rule; since D943, merged later the same day, the Worker's own limiter first, still to deploy); the
  Firefox version's ESR check (above); the dependency triage expires 2026-12-31 (D939). The network's guide
  (`platform-guide.md`) still says the platform API is "**not deployed** in any environment" (a test pins the
  sentence): since 2026-12-01 its routes are on sandbox-dev, switched off for every organisation, so "not switched on"
  is what holds; how to word it for Sodax is the Tech Lead's call (left unchanged here).
- **Added 2026-12-02: 5.3's check is done.** On 2026-12-02 the Tech Lead checked the admin (staff) portal's System
  status page: the NEAR relay tile reads On, 29.7492 NEAR available (at least 10 needed), 0 of 5 NEAR spent that UTC
  day, keys 2 of 2 on the account as full-access keys. Recorded in the go-live checklist's 5.3 (branch
  `fix/near-first-send`).
- Address impact: **none.** A record, a test, the admin's rendering, the scripts' TLS wording; no contract, key, path or
  derivation change.

