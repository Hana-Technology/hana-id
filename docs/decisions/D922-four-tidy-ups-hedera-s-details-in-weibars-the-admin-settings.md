### D922. Four tidy-ups: Hedera's details in weibars, the admin settings rows at phone width, a labels re-check command, Passport Home's list of apps

- **Date:** 2026-11-25 · **Status:** built on branch `chore/tidy-1125` (from `next`, not merged, not deployed); every
  choice below was **to confirm (the Tech Lead)**; Hedera's value and gas price rows, the rows stacking at phone
  width, Home's page line, button, closed-apps line and 100 cap, the two counts differing, "Show all apps"' 6 a minute
  and the org cap of 10 kept **confirmed by the Tech Lead 2026-11-26** ("ok": D928), the rest still to confirm (D928's
  list) · **Relates to:** D907, D908, D910, D912, D916

- **1. The approval window's folded details count a raw native amount in the chain's own unit** (D910's "Also open").
  - **Built:** one table in `packages/core/src/networks.ts`, `evmNativeUnits(chainId)`: the smallest unit's name
    ("wei", or "weibars" where a chain's relay calls it so), the decimals (`EVM_NATIVE_DECIMALS`, 18 on every chain)
    and the unit a gas price is shown in. The details' "Value" and "Maximum network fee" rows, a sponsored call's
    "Value", the gas price rows and the consent screen's limits (`nativeAmount`, which had its own Hedera check) all
    read it, as do the summary's and the amount headline's 18. Nothing is keyed off Hedera anywhere else.
  - **Decimals checked:** every surface that turns a raw native amount into the coin uses 18 (the summary, the
    headline, the details, the consent screen), Hedera included, as D910 pinned (its relay takes weibars). Sodax's 8
    for HBAR is used nowhere in the window (no token table holds HBAR); `packages/sodax/test/networks.test.ts` now also
    pins 18 and the unit name for each of Sodax's fourteen EVM chains.
  - **To confirm (the Tech Lead):** (a) Hedera's test networks 296 and 297 say "weibars" too (the same relay), while
    staying unnamed ("this network's own coin"); (b) on Hedera the gas price rows show the coin and the raw
    weibars ("0.00000071 HBAR (710000000000 weibars)", as the value rows; first built as raw weibars alone, changed
    after PR 150's review) instead of "gwei", which is a wei word; tinybars per gas (71) would read shorter but brings
    back the 8-decimal unit the partner guide warns against.
  - **Tests:** core `networks.test.ts` (the table for every listed chain, an unknown one, Hedera's three); web
    `approval-design.test.ts` (Hedera's value, fee and both kinds of gas price rows in weibars at the headline's
    scale, no "wei"/"gwei" left in its details; wei and gwei on Base, Kaia, HyperEVM and an unknown chain); e2e
    `approval-summary.spec.ts` (the six chains' value and fee rows in the live window, weibars on Hedera).

- **2. The admin portal's Signing settings rows at phone width.**
  - **Found:** two causes, both in `apps/admin/public/app.css`'s own part (not the brand's copied block). The rule
    that keeps a row's control its size (`.settings .jp-setting > :last-child { flex: none }`) also hit a row with no
    control, whose text column is its last child too: "Shared wallet" and "Other settings" kept their text on one
    line, cut off by the card at 390 px ("Off. Only a test scope can be marked as shared for now" ran past the edge),
    and the opened "Show all settings" could only be clipped. And at 390 px the controls stayed beside the text, so
    "Auto-approve policy" got a column of 0 px with its two buttons running out of the card.
  - **Built:** the size rule now picks only a control (`:last-child:not(:first-child)`), and at 760 px and under (the
    portal's phone breakpoint) each row stacks: text across the row, buttons below, wrapping. 1280 px is unchanged
    (the screenshots differ only in the relative times, "36 min ago"). The other tables on the page (Allowed origins,
    Guarded changes, Publishable keys) scroll sideways inside their card and were left as they are; no horizontal page
    scroll at 390 px before or after.
  - **To confirm (the Tech Lead):** the breakpoint (760 px, the portal's own, rather than a narrower one for rows only).
  - **Tests:** `apps/admin/test-spa/design.test.ts` (the size rule picks the control and never a lone text column; the
    phone rules). happy-dom has no layout, so the widths are in the screenshots (`hana-id-review-files/tidy-1125/`).

- **3. `admin <env> labels:check`: the stored Request labels re-checked before labels go on** (D907/D908's review,
  item 4: the check had been described by hand).
  - **Built:** `scripts/lib/admin-labels-check.ts`, wired into `scripts/admin.ts` as `labels:check` (local by default,
    `--remote`; refused on a mainnet env). It reads every `label_changes` row `pending` or `active`, 50 at a time in
    id order, through `apiPrivateD1Execute` (D916, F4: remote over D1's REST API, local from a 0600 file with
    wrangler's log off), parses each text again with core's `parseLabelDocument`, checks it still matches its stored
    sha256, and builds its lines with core's `previewLabelDocument` (with the first attached app's name, as the API's
    preview), the address book's lines and what it describes. Per version it prints its id, apps' ids, state and one
    verdict: parses the same; fails, with each error's code and path (a path can
    hold the partner's own key names: corrected after PR 150's review, which also made every printed line display-safe); reads differently, with only the
    changed lines (at most 12, each cut to 160 characters); not compared. Exits 1 on any but the first. Read-only
    (only SELECTs, tested).
  - **The choice, to confirm (the Tech Lead):** "reads differently" needs the lines the versions were reviewed with,
    and the database keeps only each text (the API builds every preview again from it). So the command compares with
    a baseline it writes itself: `--save` from a checkout of the deployed commit writes every version's lines to
    `.secrets/<env>/labels-lines-<time>.json` (0600; the documents' words are in it), and `--baseline <file>` from the
    checkout to deploy compares. A version not in the baseline (proposed since) exits 1 ("take the baseline again"),
    failing closed. Without `--baseline` it only parses and says the lines were not compared (exit 0 if all parse).
    The alternative, storing each version's announced lines in D1, needs a migration and was not built. The API's
    network rule (a test scope's documents name the test networks) is not re-checked: a scope's environment never
    changes. `docs/operations.md`'s section now runs these two steps, and is required before any deploy that changes
    the label rules while a version is stored, not only before labels go on.
  - **Tests:** `scripts/test/admin-labels-check.test.ts` on node:sqlite with the real migrations: a valid version
    (the same), one D907's 40-character rule now refuses (`sentence_text at display.formats.payment.intent.object`),
    one whose baseline lines are an older build's (the payment sentence without the account's name: reads
    differently, the two lines shown), the app renamed (reads differently), not in the baseline, a text that no longer
    matches its sha256, paging over 120 versions, the refusals (mainnet, `--out` without `--save`, another env's or
    database's baseline), and that no partner word is printed outside the changed lines. Also run once by hand against
    a local D1 with migrations 0001 to 0027 (a valid and a failing version: the verdicts and exit 1 as above).

- **4. Passport Home's 10 apps a wallet.**
  - **What the limit is:** `HOME_APPS_PER_SCOPE = 10` in `apps/api/src/home/apps.ts`, a `LIMIT 10` on each scope's
    apps inside `GET /v1/home/apps`' one SQL statement (live apps first, then deleted, oldest first), and again in the
    page's parser (`HOME_MAX_APPS = 10`, `packages/web/src/auth/home-api.ts`), which every Home view read from. It is
    per scope, so per wallet: on a shared scope every partner app shares one wallet. At the 11th app nothing errors:
    the newest apps were dropped from the row, the wallet's page and the Security tab's name sharing, with no word
    that any were missing. It is a size and cost bound (one answer holds up to 45 scopes, each app
    with up to 5 origins), not an abuse rule: D1 bills rows read and the free plan's budget (D417, D500) is per
    request. The sign-in and approval windows' D912 line (5 names, "and N more") and `GET /v1/home/devices` (100 apps a
    scope) have their own caps and were not the problem.
  - **Built (no migration, no new route; as amended after PR 150's review, below):** every scope in the answer now
    carries `appsTotal`, by the same rule as the apps listed (a stranger's count is of launched apps only, so it
    reveals no unlaunched app), and `appsOpen`; every answer carries 10 apps a scope, and only the explicit full answer
    (`all=1`) up to `HOME_APPS_ALL_MAX = 100` (first built as any `scopeId` or `appId` answer, `HOME_APPS_ONE_SCOPE`). Home's row says "and 14 more apps" after the names (and to a screen
    reader); the wallet's page says "This wallet is also used on 14 more apps." (for an app where the person has no wallet,
    first "also shared by", reworded after the review) under the apps' box, with "Show all apps", which reads the wallet alone once and shows every
    app, focus on the first new one; past 100 it said "Passport Home can show up to 100 apps here." (reworded after the review). The Security
    tab's name sharing still reads one app at a time for the first 10 and now says "This wallet is used on N more
    apps. Name sharing is shown here for the first 10." The protection is kept: the list answer's size is as before;
    first built with a count a scope that read every app row again on every answer (corrected after the review: only a
    scope over the limit is counted), and the full answer is bounded at 100 apps × 5 origins.
  - **To confirm (the Tech Lead):** (a) 100 apps in one scope's answer (the devices route's figure), and the button
    rather than reading the whole wallet each time its page opens; (b) the words of the row, the page line, the button
    and the 100 cap line; (c) the order is still the scope's (oldest first): showing the apps a person actually used
    first, which `partner-platform-spec.md` asks for a network, needs a per-person record of apps used, a migration,
    not built; (d) the name sharing list stays at 10 reads (a batch read would be a new endpoint); (e) the platform
    spec's cap of 10 undeleted apps an org creates (its line 490, "Passport Home lists 10 apps per scope today") was
    justified by this limit: Home no longer hides the 11th, so whether that cap stays is the Tech Lead's call.
  - **Tests:** API `home-apps.test.ts` (10 apps and `appsTotal` 12 in the list, all 12 in a `scopeId` and an `appId`
    answer, 100 of 103 with the count, a stranger's count without the unlaunched app, the scope's own user's with
    it); web `home-page.test.ts` (the row's words and label, the page line, "Show all apps" sending one `?scopeId=`
    read and showing all, focus, the fresher row on Back, the 100 cap, an older API without the count, a bad count
    ignored) and `home-profile.test.ts` (10 reads and the line); e2e `home.spec.ts` (the whole path over a routed list,
    with screenshots).
- **After PR 150's review (2026-11-25, branch `chore/tidy-1125`).** The independent review found nothing high (the
  window's sums are right on every chain, the admin CSS is clean). Every point fixed in the branch; each choice **to
  confirm (the Tech Lead)**:
  1. *`labels:check` printed controls raw* (a partner's key such as `"\u001b]0;pwned\u0007\u001b[2J"` is in an error's
     path). Every printed line and every refusal now goes through core's new `displaySafeLine`
     (`packages/core/src/display-safe.ts`: whatever `isDisplaySafeLine` refuses, controls C0, DEL and C1, bidi and
     invisible characters, becomes `?`), in one place (`labelsCheck`'s `log`). The "a path, never a value" claim is
     corrected in `docs/operations.md`, the script's header and item 3 above.
  2. *"Parses the same" could miss a change.* (a) A baseline now records HEAD's commit, a dirty flag and, with
     `--remote`, the API's deployed build id (`GET /v1/health`, `deploy-check`'s `observe`); a comparison prints both
     commits, refuses a baseline of this same commit unless `--same-build`, and warns on a dirty tree or a baseline not
     written from the deployed commit. The baseline format is now `hana-id/labels-check/v2` (a v1 file is refused).
     (b) Each format's parsed rules, and the parsed context and metadata, are compared as a hash of their canonical
     JSON (`(rules) <format>` lines), so `amountAtMost` 1000000000 → 5 reads differently. (c) Every attached app's id,
     name and deleted state is compared (`(apps)`), not only the first app's name. What "the same" covers is in
     `docs/operations.md` and the script's header: not the matcher's code beyond those rules, which the two commits
     name.
  3. *`--out` could replace another secret.* `--out` must now be a `labels-lines-*.json` directly in
     `.secrets/<env>/`, and the file is created exclusively (`writeNewSecretJson`, flag `wx`): an existing file is never
     replaced. `writeSecretJson` is unchanged for its other callers.
  4. *The 100-app answer cost about 3× at the list's rates* (measured 252 → 802 rows for 100 apps; the count read a row
     per app on every answer). The full list is now an explicit ask, `&all=1` beside `scopeId` or `appId`, sent only
     by "Show all apps", with its own windows (6 a minute per Home key, 12 per IP); every other answer, "Check now"
     included, carries 10 apps. The count is no longer in every answer's statement: the read takes one app more than
     its limit, and only scopes that have more are counted, in one more statement. Pinned with a counting D1 over
     `db.batch` (`home-apps.test.ts`): a 3-app scope, 2 statements and at most 45 rows; a 100-app scope, 3 statements
     and at most 380 rows; its full answer, 2 statements and at most 560 rows (the review measured 802 for the first
     version's 100-app answer).
  5. *Home's count wasn't D912's.* Decided: Home lists a wallet's closed and paused apps on purpose (a closed app stays
     findable, D462), so `appsTotal` keeps the listing's rule, and the answer also carries `appsOpen` (not deleted, not
     suspended). The wallet's page says so when some of the apps it doesn't show have closed ("This wallet is also
     used on 12 more apps, including some that have closed."). It still differs from the approval window's count,
     which also leaves out apps with no web address in force and, on the person's own wallet, apps nobody has signed
     in to yet: stated here and in `docs/security.md`. A stranger's exact total includes deleted apps, as the list
     already shows them to strangers. Tested with suspended, deleted and no-address apps.
  6. *The full answer could change the Google route.* `preferredClients` now takes the first 10 live apps' web clients
     in every answer, so the full answer's `googleClientId` is the list's (tested with a web client only on the 12th app).
  7. *After "Show all apps" and Back, the row named every app.* A row names at most 10 and says "and N more apps".
  8. *The page parsed 100 apps a scope in every answer, before cutting.* The parser now cuts first, and keeps 10 apps a
     scope unless the full answer was asked for (100).
  9. *Wording.* For an app where the person has no wallet: "14 more apps are listed with this one." The cap: "Passport
     Home can show only 100 apps here, so those 40 can’t be listed." Hedera's gas price: "0.00000071 HBAR
     (710000000000 weibars)". The auto-approve misses (`policy/match.ts`, developer-facing) name the unit from the
     table: "weibars" on Hedera.
  10. *The devices parser cut a scope's apps at 50 against the route's 100.* One constant,
     `HOME_DEVICE_APPS_PER_SCOPE` in `@hana-id/core/home`, for the route and the parser (with `HOME_APPS_PER_SCOPE` and
     `HOME_APPS_ALL_MAX`), tested.
  - Tests added for the review's gaps: `labels:check` with a malformed, 0644 or missing baseline through the real
    reader, "no usable lines", a second app renamed, a deleted app; a Hedera sponsored request (refused at decode: no
    reviewed account helper on Hedera; the rows read the unit by chain); focus back on "Show all apps" when its read
    fails or adds nothing.
  - `packages/web/test/auth/home-link-cancel.test.ts` (not changed in behaviour by this branch) failed in three of four
    verify runs on a loaded machine (load average 40 to 57, other agents running): its `idle` waited 300 event-loop
    turns, and the page's WebCrypto work runs off the loop. It now waits by the clock (up to 5 s), as does its wait for
    the relay read; the file runs in the same 2 s.
  - **The org cap of 10 undeleted platform-created apps (item 4 (e) above): recommendation, to confirm (the Tech
    Lead): keep it.** Other things still lean on small scopes: D912's `otherApps` statement on every vault minute read
    (about 2 rows per other app of the scope), `GET /v1/home/devices` and its parser (100 apps a scope), the Security
    tab's name sharing (one read per app, the first 10), and the one-scope answer's cost. The cap is per org, while a
    shared scope can span several orgs, so it bounds a scope only loosely. Before a network's scope holds, say, 50
    apps: the `otherApps` read would need a cheaper form (a count kept per scope, or the read only when the window
    opens); the name sharing would need a batch read; Home's order would need a per-person record of apps used (a
    migration) so a person's own apps come first; the full answer's window and the devices route's 100 would need a
    second look; and the platform spec's cap would have to become a per-scope one.
- Address impact: **none.** Display and read paths only (the approval window's details, an admin page's CSS, a
  read-only CLI command, Home's list and its answer's count); nothing touches the contract, a key, a path or a
  derivation.
- Note 2026-11-26 (D928): **confirmed by the Tech Lead** ("ok", PR 150's screenshots): 1(b), Hedera's value and gas
  price rows in the coin and raw weibars ("Value: 1.5 (1500000000000000000 weibars)", "Max fee per gas: 0.00000071 HBAR
  (710000000000 weibars)"); 2, the rows stacking at phone width (not the 760 px breakpoint as such); 4(a), the "Show
  all apps" button and the 100 cap; 4(b) in part, the page line "This wallet is also used on 14 more apps.", the
  button, the closed-apps line and the cap line; the review's point 5 (closed apps stay listed and the line says so;
  the approval window's count leaves them out, so the two can differ); the review's point 4 in part ("Show all apps"
  at 6 a minute per person); 4(e) and the review's recommendation, the org cap of 10 platform-created apps kept.
  **Still to confirm**: 1(a), the 760 px breakpoint, 3, the rest of 4(b), 4(c), 4(d) and the review's points 1 to 3,
  4's per-IP window, 6 to 8, 9's unit in the auto-approve misses, and 10 (D928's list).

