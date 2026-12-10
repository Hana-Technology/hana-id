### D912. The sign-in and approval windows say when the wallet is also used on other apps: "This wallet is also used on 2 other apps.", with the names behind "See which"
- Date 2026-11-24 · Status: **asked for by the Tech Lead 2026-11-24** (after D909's shared wallet for every Sodax partner
  site: one dishonest or hacked site can ask the user to approve moving money from the wallet they use everywhere, and
  nothing in the windows said the wallet is shared); the wording, the "may" line, the sign-in rule, the list's cap and
  the kept answer's 24 hours **confirmed by the Tech Lead 2026-11-25** ("ok for A to E", group A: D917); the placement and the quoted
  box still **decided while building, to confirm** (the list at the end) · Built: `apps/api/src/other-apps.ts` (`readOtherApps`,
  `OTHER_APPS_NAMES_MAX`), `handlers.ts` `handleAppConfig` (`otherApps`); core `protocol.ts` (`OtherApps`,
  `isOtherApps`, `OTHER_APPS_NAMES_MAX`, `OTHER_APPS_COUNT_MAX`, `OTHER_APP_NAME_MAX`; the field in `hana:auth-params`,
  `hana:approve-request`, `hana:consent-request`), `api-types.ts`; packages/web `vault/other-apps.ts`
  (`readServedOtherApps`, `otherAppsField`, `OTHER_APPS_WAIT_MS`), `vault/vault.ts`, `vault/login.ts`,
  `vault/approvals.ts` (`otherAppsWait`), `auth/shared-wallet.ts` (`SHARED_WALLET_TEXT`, `sharedWalletLine`),
  `auth/app-name.ts` (Passport Home's `homeAppName`, moved out of `home-api.ts` so the windows share it),
  `auth/login-page.ts`, `auth/email-page.ts`, `auth/email-storage.ts`, `auth/approve-page.ts`, `auth/css/base.css`.
  Tests: `apps/api/test/other-apps.test.ts`, `apps/api/scripts/test/other-apps-bound.test.ts`,
  `packages/core/test/other-apps.test.ts`, `packages/web/test/vault/other-apps.test.ts`,
  `packages/web/test/auth/shared-wallet.test.ts`, `apps/e2e/tests/shared-wallet.spec.ts`. Amended the same day after PR
  141's security review (the section at the end of this entry): `vault/other-apps.ts` (`windowOtherApps`,
  `readKeptOtherApps`, `keepOtherApps`, `OTHER_APPS_KEPT_MS`), `vault/boot.ts` (`keptStore`), core's
  `otherAppsUnknown`, `handlers.ts` `appGate` (`<appId>:config:hana:minute`), `auth/css/approval.css`.
- **The words** (the same everywhere): "This wallet is also used on 2 other apps." ("on 1 other app." for one), then
  "See which". Opened: the other apps' names, one per line, each quoted in the partner-words box (the marks inside
  the box with the name, tight against it: 2026-11-25, below), at most 5, then "and 3 more apps" ("and 1 more app") for the
  rest, then "Any of them can ask you to approve payments from this wallet, so check who is asking each time." Plain
  words only (D853; `auth/shared-wallet.ts` is on the sign-in pages' word scan). "Apps", not "sites": the windows call
  partners apps everywhere else ("Signing in to {App}", "From {App}").
- **Where:** right under who is asking, outside its box: the box holds the partner's own name and web address, and
  this line is Journear's. In the sign-in window: under "Signing in to {App} at {web address}" on the method chooser,
  on the way to Google, and on the email step's own screens (the address, the code, the waits between them, the
  chooser again after a cancelled Google screen); not on the follow-up screens after Google (they can be about another
  wallet or a link) and not in the key window's "Confirm it’s you". In the approval window: under the "From {App}" box,
  before the account line, on a request and on the automatic approvals consent screen; never in the partner's labels
  box. Muted small text like the account line, a native `<details>` (no colour box, no icon), so it comes before every
  warning and doesn't compete with one: the red and amber boxes keep their order and colours (tested: the same alerts
  in the same order, all after the line). Before, the screens had nothing here; screenshots for the Tech Lead at 390 and
  1280 px, light and dark, before and after (`apps/e2e/tests/shared-wallet.spec.ts`, `HANA_SHOTS_DIR`).
- **Who counts** (`readOtherApps`): the other apps of the app's scope (one scope is one wallet) that are not deleted,
  not suspended (any suspension bit, or the legacy status), have had a sign-in (`first_login_at`; after PR 141's
  review, below) and have at least one web address in force now. An app with
  no address in force (none yet, or only one still in its waiting period) can't be used by any site, so it doesn't
  count; it counts from the next read after its first address takes effect. **Test and live apps:** they never share a
  scope (D51), so a test app's line counts test apps only and a live app's live apps only; nothing else to decide. An
  app no one has signed in to yet is neither counted nor named (it counts from the read after its first sign-in), as
  Passport Home doesn't list it to people outside its scope (D462). Names oldest first (`created_at`, then id),
  as stored; the vault and the windows cut each one as Passport Home shows it (`homeAppName`: trimmed, at most 60
  characters then "…", one with a control, direction-changing or invisible character, or over 200, becomes "Unnamed
  app"; the app still counts), and they reach the page only as text nodes.
- **How it reaches the windows:** `GET /v1/app` carries `otherApps: {count, names}` only on the vault's own read
  (`Origin: VAULT_ORIGIN`), from one D1 statement on every read (no cache, as `partnerLabels`; phase `otherApps`); `count`
  0 for an app alone; a failed read leaves the field out (log `other_apps_unavailable`). Its cost: one more statement
  on the vault's read (H9's minute read included, `apps/api/test/home-devices.test.ts` now counts 8 and 9), about 3 rows
  read for an app alone and about 2 more per other app and its addresses (through the `apps_scope_id` index). The vault keeps the latest
  answer that had it (an answer without it, a failed read, keeps what it knew) and passes it, only when `count` is at
  least 1, in `hana:auth-params` (from the login's own read, as the logo) and in each `hana:approve-request` and
  `hana:consent-request`, all posted to the auth origin only. The login popup hands it to the email step in its own
  sessionStorage context. Freshness as the logo's: the vault's latest `GET /v1/app` answer (read when the vault starts
  and kept; read again whenever the vault re-reads the app for something else: the policy, raw signing, the mainnet
  demo, partner labels; a login uses the answer the vault holds). A request that reaches the approval
  queue before the vault's first answer had the field waits for one read, once, at most 3 s (`OTHER_APPS_WAIT_MS`), and
  then goes with the line or without it: never blocked or failed by it (`approvals.ts` `otherAppsWait`). The request's
  first check (`enqueue`) and its send leave the field out rather than lose the request should the popup refuse it.
- **An app alone sees no change at all:** the vault sends no field, the windows draw nothing, and each screen is the
  older one element for element (tested in unit tests and in the stack: no `.shared-wallet`, no new text, the box
  followed by the buttons or the account line as before).
- **The partner page never learns it:** the field is served only to the vault's origin (a partner page's own
  `GET /v1/app`, and the export window's on the auth origin, never carry it); the vault never puts it in anything it
  sends the partner page (its port, events, errors); the windows are cross-origin to the partner page. Proved by
  `packages/web/test/vault/other-apps.test.ts` (no name, nor the field, in any port message or window message to the
  partner) and `apps/e2e/tests/shared-wallet.spec.ts` (the partner page's own `GET /v1/app` and every message it
  received on its window and its MessagePorts, recorded from before its scripts ran, carry neither the field nor the
  other app's name, while both windows show it). Residual, as for `partnerLabels` and the consent status: the Origin
  header is a browser's guarantee, so a client outside a browser that forges `Origin: VAULT_ORIGIN` with the app's
  publishable key (which is public) can read the count and the names of the apps on that key's scope that have had a
  sign-in. (Corrected after PR 141's review: this branch first said they were "names users see in the windows and
  Passport Home anyway", which was wrong for apps no one had signed in to, which Passport Home hides from strangers.)
- **The stack:** every app the specs make is on the `e2e` scope unless it names another, the hosted demo's and the
  stamps site's included; the stack's mocked /v1/login records no first sign-in, so none of them counts and their
  windows show no line (the stamps spec's checks of the line, added first, were taken out again). The new spec uses
  scopes of its own and marks the apps that should count `launched`.
- **Not built:** a Google-only app's sign-in window goes straight to Google, and any app can send it straight there
  too (`hana.login({method: 'google'})`, `login-page.ts`), so the line shows only for the moment before Google's page;
  the chooser is where it stays on screen, and the approval window is the screen relied on; a tab left open keeps the count it read until the
  vault reads the app again (an app added meanwhile shows from then); a consent to automatic approvals given while the
  scope had N apps isn't asked again when another joins (auto-approved Sodax swaps stay deferred, D708).
- **A gate for the partner platform (D913):** `docs/partner-platform-spec.md` makes this line a condition of the
  platform switch (its question N6, answered yes by the Tech Lead 2026-11-24; its build order: "The platform switch
  stays off for every org until P0 is deployed, N3 is decided and, per N6, the "also used on other apps" line has
  shipped"). So this line must be deployed and live in an env before the partner platform is switched on for any
  organisation there; merging this branch alone doesn't meet the gate.
- **Address impact: none** (display and one read of D1; nothing signed, decoded or derived changes).
- **To confirm** (decided while building; (1), (3), (4), (6) and (7) **confirmed by the Tech Lead 2026-11-25**, the
  section at the end): (1) the words, "apps" and "payments" included, and the "may" line below; (2) the placement,
  right under who is asking and outside its box, on the screens listed above; (3) the counting rule: not suspended, not
  deleted, a web address in force, and a sign-in recorded (this last part follows PR 141's review and the main session's
  recommendation; the D462-exact alternative, apps no one has signed in to shown only on a read that carries a valid
  live share of a user of the scope, is not built); (4) the cap, 5 names then "and N more apps"; (5) the names quoted in
  the partner-words box; (6) the kept answer's 24 hours, and 0 never kept; (7) the "may" line's words.

#### After PR 141's security review (2026-11-24): what changed, each decided while building, **to confirm**
1. **MEDIUM (M1): a hostile partner page could hide the line in its own approval window.** `GET /v1/app` counted every
   caller from one IP in one window (`<appId>:config:minute`, the plan's 20 a minute), the partner page's reads and the
   vault's alike; the vault's first read comes after it reports ready, and a request that found no answer went without
   the line. A page that read its config 20 times a minute before creating the SDK made every approval open without
   it. Fixed three ways: (a) a Journear page's own read (the vault's or an auth page's, `caller.page`) counts in a
   window of its own, `<appId>:config:hana:minute`, with the same cap, so the partner page's reads can't use it up; that
   one window serves the vault's policy, raw-signing, consent, share and other-apps reads alike (tested: 20 partner reads
   from one IP, the 21st refused, the vault's and the export window's still answered with the apps); (b) the vault
   keeps its last answer that named other apps in the vault origin's localStorage (`hana.other-apps.<appId>`, the vault
   frame's own storage in the partner site's partition, which the partner page can't read or write), with when it was
   read. **A kept answer never proves "alone"** (corrected the same day after an automated check of the first fix, which
   also kept a count of 0: an app joining the scope later could then be hidden behind an old "alone" while a hostile page
   blocked the reads): a count of 0 is never kept, and a fresh read of 0 deletes the entry. **Staleness rule:** a kept
   count of 1 or more is used only while younger than **24 hours** (`OTHER_APPS_KEPT_MS`, on the vault's
   server-corrected clock: about the longest a vault session lives, the contract's 24 h less 10 min, so it covers one
   sign-in's tabs and the next day's return while an answer that may be stale, an app added or removed since, is never
   shown longer; it can only over-warn or under-count, never hide the line); one older, from the future or unreadable is
   deleted; the next successful read replaces it; one entry per app id (overwritten, never appended), so it can't grow
   without bound. (c) When the vault has no fresh read in this session and nothing kept, a request waits once (3 s) and
   then the windows get `otherAppsUnknown` and say **"This wallet may also be used on other apps."** in the same place
   and style, with no "See which". **Only a fresh successful read saying 0 shows nothing.** So an app alone on its
   wallet shows nothing in the normal case; its users see the "may" line only when the vault's reads failed (refused,
   late or without the field) in that vault session and the 3 s wait ran out (the sign-in window too, when its read had
   no field). The sign-in window takes the vault's knowledge the same way. Reproduced and covered:
   `packages/web/test/vault/other-apps.test.ts` (a fresh 0 shows nothing; every read refused with 429: a new tab shows
   the kept apps and names; a fresh 0 before (nothing kept) or an older kept 0 plus a failed read: the "may" line; a kept
   answer past 24 hours is ignored and deleted), `apps/api/test/other-apps.test.ts` (the exhaustion attempt) and
   `apps/e2e/tests/shared-wallet.spec.ts` (the vault's reads routed to 429 in the browser: the stack doesn't enforce rate
   limits). Residual: a partner page can still load many vault frames to use up the vault's own window from one IP;
   the kept answer and the "may" line cover that, and a kept answer can then be up to 24 hours old.
2. **MEDIUM (M2): apps no one had signed in to were counted and named**, showing an unreleased app's name to anyone who
   opened a window on any site of the scope and undoing D462. Now only apps with `first_login_at` count, in the count and
   the names. The residual above corrected.
3. **LOW (L1):** the "Not built" note now says any app, not only a Google-only one, can send the sign-in window straight
   to Google, so the approval window is the screen relied on.
4. **LOW (L2): a name could read as Journear's words** (an app named "and 40 more apps", or an instruction). Each name
   is now quoted and set in the approval window's partner-words box (`.shared-wallet-apps .partner-words`, the style of
   partner values in the labels box), still text only; "and N more apps" stays Journear's, unboxed.
5. **LOW (L3):** the API test asserts the status of a partner-origin read with the vault's other headers (200, no
   field); the e2e disclosure test now also drives the consent window for automatic approvals and a rejected request's
   error event. Unit-only: the export window's read (it never asks for the field), the email step's screens and the
   follow-up screens' absence of the line, a malformed kept entry, and the API's failed-read path.
6. Screenshots retaken (closed, open, and the "may" line in both windows; 390 and 1280 px, light and dark).

#### Confirmed by the Tech Lead (2026-11-25), and the quotation marks' spacing
- **Confirmed:** the Tech Lead answered "ok for A to E" on 2026-11-25 (in full "ok for A to E except E's 17, what
  does it mean …?"; E's 17 is about D914, not this line; the whole list and answer are in D917). Group A, its items 1
  to 5, was this PR's five points: 1. the main words, "This wallet is also used on 2 other apps." with "See which" and
  its note ("Any of them can ask you to approve payments from this wallet, so check who is asking each time."); 2. the
  neutral fallback "This wallet may also be used on other apps."; 3. only apps someone has signed in to are counted
  and named; 4. at most 5 names, then "and 3 more apps"; 5. the answer remembered for 24 hours (a count of 0 never
  kept). So items (1), (3), (4), (6) and (7) of the "To confirm" list above, and the "may" line and 24 hours of item 1
  of the review's section, are confirmed. Not among the five, so still decided while building, **to confirm**: (2) the
  placement and (5) the quoted partner-words box.
- **The quotation marks' spacing** (seen in the screenshots: “ Stamp Trail ” read with gaps, because the marks sat
  outside the box and its padding and border came between them and the name): the marks now sit inside the box, in the
  box's one text node with the name (`auth/shared-wallet.ts`), as the consent screen shows a policy's label in its
  quotation marks; a long name that wraps keeps them on its first and last line, and a right-to-left or mixed-script
  name keeps them at the outer ends (the box isolates its direction). What screen readers hear is unchanged (each item
  still reads “Stamp Trail”), the name is still a text node only, and no words changed. Tested:
  `packages/web/test/auth/shared-wallet.test.ts` (each item is the box alone, the box one text node starting and ending
  with a mark) and `apps/e2e/tests/shared-wallet.spec.ts` (`marksHugNames`: both marks drawn inside the box's own line
  boxes, in both windows; a long, an Arabic and a mixed-script name at 390 and 1280 px, the long one wrapped).
  Screenshots retaken, plus `after-sign-in-long-names-open-…` for those three names.

