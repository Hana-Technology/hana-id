### D928. The Tech Lead confirms the words and rules shown for pieces P0, P1, P2, P6 and P7 and the tidy-ups, and decides no fresh sign-in for a look-up; three Sodax fork follow-ups done; what stays open
- Date 2026-11-26 · Status: the points below **confirmed by the Tech Lead 2026-11-25/26**; the look-up's fresh sign-in
  **decided by the Tech Lead 2026-11-26** (not required; the 12-hour option left as an option); the fork's three
  follow-ups **answered by the Tech Lead and done**; every point not put stays as its entry left it (the list at the
  end) · Relates to D914, D915, D916, D918, D919, D922, D925, D926 · Built: nothing (docs only); the current-state
  docs that still called a point confirmed here "to confirm", or the example "not pushed", are corrected
  (`docs/partner-platform-spec.md`, `docs/security.md`, `docs/sodax-sdk-integration.md`)
- **How it was put.** One pull request at a time, each a UI change shown with screenshots and a short "To confirm"
  list, by the coordinating session. What was put is summarised below in that session's own words; **the Tech Lead's
  words** follow each; then the mapping (this entry's), which counts a point as confirmed only where the summary put
  it as its entry states it. A point put more loosely than its entry states it, or not put, stays open.
- **1. PR 145, D915 (P0, the shared-scope rules).**
  - *Put:* the partner console's message "Auto-approve is off for apps that share a wallet. This app uses the same
    wallet as other apps, so users approve every request themselves."; the admin portal's "Auto-approve is off for
    apps that share a wallet: every signature asks the user." and its "Shared wallet" row ("On: several partners' apps
    share this scope's wallet." / "Off. Only a test scope can be marked as shared for now."); a wallet can only be
    marked as shared on the test setup for now; once marked it can't be unmarked.
  - *The Tech Lead's words:* "ok" (sent twice).
  - *Maps to:* the three texts as built; test scopes only (after PR 145's review, item 3, and point 6's after-review
    half); the one-way mark, as a rule (not the database triggers that hold it, point 1). D915's point 8 is closed by
    D916, whose two titles are confirmed under 2.
- **2. PR 143, D916 (P1, the `platform` actor).**
  - *Put:* the notice email's "Proposed by" row, "the organisation's platform key (pkc_…)"; the console Audit page's
    "your platform key pkc_…"; the alert titles "Auto-approve found on an app that shares a wallet" and "A shared
    wallet's mark was removed by hand"; keeping the term "platform key", with the note that it isn't the plainest term
    and that the email's waiver sentence is untrue for a platform proposal and is to be corrected in the screens piece
    (P5).
  - *The Tech Lead's words:* "ok".
  - *Maps to:* F7's notice wording; point 7 in part (the console's "your platform key", the term); the two titles
    ("After P0 merged"). The waiver sentence is recorded, not decided: P5 corrects it, as D916's "Found in A7" says.
- **3. PR 148, D919 (P6, per-app User IDs).**
  - *Put:* the rule: each app created on a shared wallet from now on gets its own User ID and Support ID for the same
    person; apps that existed before the wallet was marked keep the IDs they have; wallet addresses unchanged;
    partners can still match by wallet address; the network's owners will be able to see one person across apps in
    the next piece. The admin portal's row "User IDs. Its own: each person gets a User ID and Support ID on this app
    that no other app shares."
  - *The Tech Lead's words:* "ok".
  - *Maps to:* the design as built, in those terms (D913's, now seen built); point 6 in part (the "Its own" text). The
    cross-app view is P7, item 6.
- **4. PR 150, D922 (the tidy-ups).**
  - *Put:* Passport Home's "This wallet is also used on 14 more apps." with a "Show all apps" button, and the variants
    "…on 12 more apps, including some that have closed." and "Passport Home can show only 100 apps here, so those 40
    can't be listed."; closed apps stay listed in Passport Home and the line says so, while the approval window's
    count leaves closed apps out, so the two numbers can differ; "Show all apps" limited to 6 requests a minute per
    person; the limit of 10 apps per organisation kept for now; the Hedera details reading e.g. "Value: 1.5
    (1500000000000000000 weibars)" and "Max fee per gas: 0.00000071 HBAR (710000000000 weibars)"; the admin portal's
    settings rows stacking at phone width.
  - *The Tech Lead's words:* "ok".
  - *Maps to:* 1(b) and the review's point 9 for the gas price; 2, the stacking (not its 760 px breakpoint as such);
    4(a), the button and the 100 cap; 4(b) in part (the page line, the button, the closed-apps line, the cap line);
    the review's point 5; the review's point 4 in part (6 a minute per Home key; read as "per person"); 4(e) and the
    review's recommendation: **the org cap of 10 platform-created apps stays**.
- **5. PR 149, D918 (P2, platform keys).**
  - *Put:* the Platform keys page and its intro ("Keys your organisation's backend uses to manage its test apps on
    Journear Passport. Journear holds only the public half of each key. A new key starts working when an owner
    confirms it, or 24 hours after Journear emails your security contacts and owners about it."); the states
    "Working", "Waiting for another owner", "Waiting for your acceptance", "Stopped"; the register form with "Never
    paste a private key."; the "New platform key registered" email with its review and "Cancel this key" buttons and
    "That link only opens the key's page. An owner confirms it there, after signing in again with Google."; five more
    emails and the admin panel, by name only; two keys at a time, with the page suggesting a standby; stopping a key
    is never refused by our general limits and has its own generous ones; a key registered within 7 days of a
    security-contact change waits until that period ends, and the page says "Waiting until {date}: your security
    contacts changed recently."; a key that staff registered works as soon as an owner of the network accepts it.
    Asked, the session also explained the piece: register, announce, start working on an owner's confirmation or after
    24 hours, with four eyes on real money; expire after a year; stop at once; two keys at a time; nothing can use a
    key yet.
  - *The Tech Lead's words:* "ok".
  - *Maps to:* point 14 in part (the words shown; the five emails and the panel were named, not shown, so their words
    stay open); D914's standby-key advice (its note); PR 149's review point 7, the principle (7a's figures were put
    only as "generous"); the hold after a contact change (the review's point 8 and the second review's point 3; as
    built, registration itself is refused for 7 days after a change, and a change after registration holds the key's
    announcement until 7 days after it, which is what the line says); the "decide knowingly" point that a staff key
    is in force on an owner's acceptance (D914's 21, confirmed in D917; now taken knowingly). The explanation was of
    the design of D913, D914 and D917; it confirms nothing beyond it (the year's end recorded as `expired`, point 1,
    was not put).
- **6. PR 153, D925 (P7, linking).**
  - *Put:* the console's "Find a person by an app's ID" box and its intro; the warning "Never give one partner another
    partner's ID for the same person. Each partner should only see its own."; "Only owners can see this. Each look-up
    is recorded in your Audit."; Passport Home's "The company behind these apps can see which of them you use with
    this wallet." and the "Journear Support ID" box with "Give this only to Journear support, not to an app's support
    team. If an app's support team asks for your Support ID, give them the one that app shows you."; the admin Support
    lookup finding a person by either kind of code and saying which; a frozen organisation can't use the lookup; the
    weekly alert at 500; the audit storing a reference only staff can match instead of the person's ID; the limits (60
    an hour and 300 a day per person, 1,000 a day per organisation; alerts at 30 an hour, 200 a day, 500 a week); an
    owner doesn't have to sign in again to use the lookup, with the stricter option (a sign-in within the last 12
    hours, about half a day's work) offered "if you want it".
  - *The Tech Lead's words:* "ok".
  - *Maps to:* the words shown; points 1 and 2 (Home's code labelled as Journear's, the line naming no network) and
    the review's point 7's line; the staff lookup's behaviour (not its words); the review's points 1, 5 (the
    thresholds) and 8 (the reference; not its erasure half); the limits' figures (not point 5, whether a member's
    limits follow them across orgs). **Decided:** no fresh sign-in for a look-up; the 12-hour option was not taken up
    and stays an option, not built.
- **7. The Sodax fork (D926), three follow-ups, done.** The personal commit email on the fork's two commits: "it's
  fine" (left as is). Workflows on the fork: "switch them off" (GitHub Actions disabled on
  `Hana-Technology/sodax-sdks`; none had run). Pushing the example branch: "yes" (`sodax-bundle-example` pushed to the
  private sample repository `Hana-Technology/hana-id-sodax-sample`, with the seven earlier commits of `feat/sdk-0-5-0`
  it builds on; its `main` unchanged).
- **Still to confirm after this, D915 to D926** (one line each, for the next questions; "decide knowingly" marked):
  - **D915 (shared-scope rules):**
    - The database itself refuses unmarking a wallet, marking it while an app has auto-approve, and changing who
      created an app; a policy written straight into the database is reported within the hour, not blocked (point 1).
    - A deleted app's leftover policy doesn't stop its wallet being marked as shared (point 2).
    - When a real-money shared wallet opens: its apps' raw signing refused too, and the mark refused while raw
      signing is on or waiting (point 3, the review's item 3).
    - The admin command line refuses any new auto-approve policy on a database without migration 0026 (point 5).
    - The "Shared wallet" switch sits on each app's page, as the admin portal has no page per wallet (point 6).
    - The console doesn't show the wallet-level line "apps here get their own user IDs, and auto-approve is off"; it
      says it on each app's tabs (point 7).
    - Sodax's wallet must be marked as shared before its first partner app is made (point 9).
    - Do staff want a "shared wallet" tick box on the admin portal's create-app form? (The command line has it; the
      review's item 6.)
  - **D916 (the `platform` actor):**
    - An extra database check on changes to who proposed a waiting change (point 1).
    - The security events table keeps its built-in check rather than a trigger (point 2).
    - The console's own audit log keeps its own list of who did it, without "platform" (point 3).
    - Screens name a platform key by its id (`pkc_…`), not its label, until P2 or P5 adds it (point 4).
    - "Changed by" for an emailed link reads "an emailed link" (point 5).
    - What `ledger-check` counts as a failure needing a rollback during the deploy, and which background writes it
      allows (point 6 and the review's job-move rules).
    - After a rollback, the security feed's position goes back to the snapshot: a digest may repeat, none is missed.
    - Words not shown: "Platform key: a limit was reached", "Platform key: many failed requests in a minute", "Many
      look-ups of one person across apps"; "Requested by your platform key pkc_…"; "Changed by" and the digests'
      "the organisation's platform key (pkc_…)"; the admin's "Platform key" (point 7, the rest).
  - **D918 (platform keys):**
    - A key's year ends as "expired", not as "stopped" (point 1).
    - Each key's wait is fixed when it is registered; only local test setups, by their name, get a shorter one
      (point 2).
    - The API keeps the email of whoever registered and confirmed, so it can itself refuse the same person twice on
      real money (point 3).
    - One fresh Google sign-in covers all the wallets a key names (point 4).
    - The fresh sign-in's signed message includes the key's label (point 5).
    - Stopping a key needs no fresh sign-in (point 6).
    - Decide knowingly: keys can be registered while the organisation's platform switch is off, and are reviewed when
      it is switched on (point 7).
    - A staff key that comes into force on acceptance gets the stop link in its first email, which counts as its
      confirmation email (point 8).
    - The stop email lists the organisation's other waiting keys, each with its cancel link (point 9).
    - A key not accepted, or not announced, within 7 days is cancelled automatically (point 10).
    - On real money, who may confirm a key that a second staff member approved, and an owner with the registering
      staffer's email can't accept it (point 11).
    - The hourly check that keeps the API's copy of "frozen" in line with the console (point 12).
    - Only current members are named; someone who left reads "a former member" (point 13).
    - The words of the five other emails, the admin panel and the refusals, and the label rule (1 to 40 characters,
      no "Journear", nothing like an address) (point 14, the rest).
    - The emailed one-click stop link: 7 days, single use, opening it alone stops nothing (point 15; D914's proposal
      3, its key half).
    - The stop's own limits: per owner 20 a minute and 100 an hour, per organisation 40 a minute and 200 an hour, at
      most 300 repeats that change nothing a minute across organisations, and an alert at 3 stops in an organisation
      or 10 across organisations within 10 minutes (7a).
    - Open: stopping a publishable key still counts against the shared limit of 5 an hour per organisation and 20
      across, so a burst elsewhere can refuse it (the review's point 7). **Decided and fixed 2026-11-26 (D935):** out
      of the breaker, 20 an org a clock hour of its own.
    - Decide knowingly: the short wait for local test setups is held only by the setup's name until P10's guard, so
      P10 must ship before the platform is switched on anywhere.
    - Decide knowingly: the API's copy of "frozen" can lag the console by up to about an hour when its write fails.
    - Decide knowingly: registering the same public key twice is refused, naming its fingerprint.
  - **D919 (per-app User IDs):**
    - The database refuses an app whose ID kind doesn't match its wallet's mark, stricter than the spec (point 1).
    - Older apps on a shared wallet get the per-app records too, so the network's view lists every app (point 2).
    - Those records are held by a database rule, their Support codes by an alphabet check (point 3).
    - The erase command also takes the wallet-level User ID and Support ID, and refuses a Support ID several people
      share (point 5).
    - The admin row's other text ("The scope's: …") and its last line (point 6, the rest).
    - An app with its own IDs can't be moved to another wallet; older apps follow the older rules (point 7).
    - The API needs migration 0030 before it deploys; the schema number stays 9 (point 8).
    - Mark a real network's wallet, and create its partners' apps, only once P7 is deployed (point 4's
      recommendation).
    - Restoring a database export with these rules in it is untried; the account move starts with a rehearsal (the
      review's point 9).
  - **D922 (the tidy-ups):**
    - Hedera's test networks also say "weibars", while staying unnamed (1(a)).
    - The phone-width switch at 760 px, the portal's own, rather than a narrower one for these rows (2).
    - `labels:check` compares against a file of lines it writes itself, rather than storing them in the database (3).
    - Home's other words: the row's "and 14 more apps", "14 more apps are listed with this one." where the person has
      no wallet, and the Security tab's "This wallet is used on N more apps. Name sharing is shown here for the first
      10." (4(b), the rest).
    - Home lists a wallet's apps oldest first, not the ones the person used first (4(c)).
    - The Security tab's name sharing stays at the first 10 apps (4(d)).
    - `labels:check`'s safe printing, its baseline's commit checks and rule comparison, and its output file only new
      and inside `.secrets/` (the review's points 1 to 3).
    - "Show all apps" also limited to 12 a minute per IP address (the review's point 4, the rest).
    - The full list keeps the same Google sign-in client; a row names at most 10 apps; the page cuts the list before
      reading it; auto-approve's developer messages name Hedera's unit; one constant for the devices list (the
      review's points 6 to 8, 9's last part, 10).
  - **D923 and D926 (Sodax):**
    - Keep `hana-id` as the default Stellar wallet id, with the `journear-passport` option for hosts like Sodax.
    - No change on the EVM side; the production domain will decide the wallet's identifier there.
    - The widget's address gets no exception: proposed, announced and confirmed per partner app like any other
      address (D926).
    - Proposed, not decided: P11, our windows show the partner's page instead of only the widget's address; P12, the
      widget's address accepted only inside a partner's page (D926).
  - **D924 (deploy readiness):**
    - `ledger-check`'s stricter check of every index and trigger against this checkout's migrations (Found 1).
    - `gen` refuses, writing nothing, when it doesn't know the usage database's id, unless told "off" (Found 2).
    - The deploy runs the usage ledger's step before the D1 migrations (Found 4 to 8).
    - Each test fix for a loaded machine (Found 9), and each of the 13 fixes after PR 151's review (among them the
      names test's cost ratio and `deploy-check`'s new Hyperdrive read, untried against Cloudflare).
    - Decide: the email budget, keep 333 a day, Stamp Trail's 200 and the tighter limits, or lower them.
    - Decide: the deploy tag's name (recommended `sandbox-dev-<date>`).
    - Decide: Sodax's test wallet not marked as shared in this deploy (recommended; the mark can't be undone).
    - Decide: the Sodax sample site's address, to check before and after the deploy.
  - **D925 (linking):**
    - Words not shown: "This person on your apps", "Each app made after this wallet was shared gives this person a
      User ID and Support ID of its own.", "Show their ID on each app", the viewer's "Only owners can see this
      person's ID on each of your apps.", "User ID (all your apps)" and "Support ID (all your apps)", the search
      field's label and its results, "Open this person", "More than one person has this Support ID. Ask for their User
      ID instead.", the Audit's "Person looked up across your apps", and the admin portal's "Matched …" and "This
      person on each app" words.
    - Decide knowingly: the API trusts the console that the person is an owner, checked twice there (point 3).
    - Decide knowingly: the audit row is written after the read and before the answer (point 4).
    - Decide knowingly: an owner's limits follow them across organisations (point 5).
    - Decide knowingly: staff see everyone who shares a Support ID; only the console refuses it (point 6).
    - Only shared wallets and live apps; a suspended app is still listed; staff see a closed app's rows for 30 days
      (point 7).
    - The panel loads only when pressed (point 8).
    - The search is a separate box for owners, not the Users screen's search (point 9).
    - At most 100 apps an answer, most recent first (point 10).
    - The command-line look-ups stay as they are (point 11).
    - No timing padding (point 12).
    - An erasure leaves the console's audit rows as they are (the review's point 8, its erasure half).
    - Later: Passport Home shows each app's own Support ID on a shared wallet (the review's point 7).
    - Move the person's User ID out of the user detail request's path (the review's point 12).
    - Kept as an option, not taken: a sign-in within the last 12 hours for look-ups.
  - D920 and D921: nothing open. Before D915, the open points are D917's list, less D914's standby-key advice
    (confirmed here).
- Address impact: **none.** Display wording, rules already built and records of answers; nothing touches the
  contract, a key, a path or an address derivation.
- **Settled by the Tech Lead (2026-11-26)** (he answered "ok all" to the recommendations). Every "to confirm" point of this entry and its numbers are accepted as built; the open items of its list
  that were put to him are recorded as settled under their own decisions (D918, D923, D924, D925, D926).

