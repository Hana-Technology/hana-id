### D955. The partner console's scope page is the **Wallet settings** page everywhere, and a scope is "wallet settings" in everything a partner reads there; no "scope", "timelock" or "contract" in those texts
- Date 2026-12-02 · Status: **built, not merged, not deployed** (`feat/console-scope-page-wording`, from `next` @
  `b5be89ed`; wording only: no form, button action, request, route, permission or API field differs).
- Asked (the Tech Lead, 2026-12-02, yes to D954's follow-ups): "Tidy the scope page's remaining technical wording
  ("scope", "timelocked") and the three different names for that page."
- **The page's name: "Wallet settings"** (its title), "wallet settings page" (the text of every link to it: the notes
  on Web addresses, Signing and Request labels, Email login's two steps, Login & sessions, the review page's "Back to
  wallet settings", the server's `not_owner` detail, the partner email's cancel line, the staff app's two hints).
  Replaces "Google clients and on-chain owners" (title), "on-chain owners page" (D954), "the scope's page" (Login &
  sessions) and "scope" (Email login). Why not keep D954's "on-chain owners page": the page also holds the Google
  clients, shared login and the waiting changes, and Login & sessions links it for the Google client, where "on-chain
  owners page" reads wrong; "wallet settings" is already the console's word for a scope (Platform keys, the confirm
  words, D954's notes), so the page's name and the term are one thing. D954's merged notes now link "wallet settings
  page" (text otherwise unchanged). The constants: `SETTINGS_TITLE`, `SETTINGS_PAGE`, `SETTINGS_ARE` in
  `apps/console/web/src/pages/app/ChainOwner.tsx`.
- **The term: "wallet settings"**, explained once where a page explains it (the page's header, Email login's step 2):
  "shared by the apps that give each user the same wallet". Email login's second explanation ("the apps that share each
  user's wallet") is gone; the Apps list says "Apps that share wallet settings give each user the same wallet". A real
  identifier is a labelled value: "ID: s1" (with Copy), "client ID: email:s1", "Wallet settings ID: s1" on the review
  page, "(ID: s1)" on a shared wallet's Overview. The page no longer shows the action nonce (a counter partners never
  use; the client-proof helper still shows it, labelled).
- **"Timelocked" says what happens**: "A change made here waits a set period, during which any on-chain owner can
  cancel it; then any owner clicks Execute to make it take effect. A change marked “at once” takes effect straight
  away." The page doesn't know the contract's delay (its answer carries none; adding it would be a behaviour change),
  so the header says "a set period" and each waiting change keeps its own time (column "Ready from"; "Ready: any owner
  can click Execute" once unlocked; **Cancel** confirms with "Cancel it at once", as the header promises for anything
  not waiting; an Execute pressed a moment early, which the API refuses as `change_locked` under the console's
  `conflict`, reads "This change isn't ready yet. Try again in a minute." (`web/src/messages.ts` `UPSTREAM_TEXT`: words
  only, the code and the server unchanged)). "Pending on-chain changes" is "Changes waiting to take effect"; Email login's badge
  "Waiting for the chain" is "Waiting period". The review page's "when" line now says "At once, when you confirm." for
  a cancel too (it said "after the contract's timelock", untrue for a cancel).
- **The 5-owner limit** (D954 follow-up): where the note for an owner who isn't an on-chain owner says how to be added
  (the page's case (a), and the app tabs' notes, which read the same answer), a line follows when the organisation's
  owners plus the scope's NEAR owners (which "set the on-chain owners to your organisation's owners" keeps, D353) come
  to more than 5: "There can be at most 5 on-chain owners, and your organisation has 6 owners, so making you one is
  refused until it has 5 or fewer." (with NEAR owners: "...your organisation's owners plus the NEAR accounts that are
  on-chain owners come to 6, so making you one is refused until there are fewer."). The server's refusal says the same:
  "There can be at most 5 on-chain owners, and your organisation's owners plus any NEAR account owners come to more:
  remove owners in the organisation first". An on-chain owner, who has the **Propose: set the on-chain owners…**
  button, sees under it (from the review of PR 184; the button is unchanged): "There can be at most 5 on-chain owners,
  and that would make 6, so this is refused until your organisation has fewer owners." Both lines count as the server
  does: the scope's NEAR owners plus the organisation's owners who can act now (not disabled, any owner grant
  matured), so the number can be lower than the Members page's list; "6 owners who can act" was considered and left
  out as less plain (the Members page's own lines say who is disabled or still waiting).
- **The web-address wait** (D954 follow-up): "(24 hours on production deployments)" suggested a shorter wait on the test
  setup, untrue for Journear's web addresses on a shared wallet or a platform-created app (24 h everywhere unless a
  second person confirms, D931). The Add web addresses panel, the note's case (b) and the review page now say "after the
  security delay (up to 24 hours)": true for the partner's own (60 s on sandbox-dev, at least 24 h on production) and
  for Journear's. If a production manifest ever sets `appChangeDelayMs` above 24 h (the schema allows up to 7 days),
  these three texts must change with it.
- **What changed**: 92 strings and 2 new lines, listed old → new with every kept hit and why in the review folder's
  `wording.txt` (`hana-id-review-files/console-scope-wording/`): the page (title, header, ID line, panels, notes,
  viewer and frozen lines, change texts, the Add client steps), the app tabs' notes' link, Login & sessions, Email
  login, the review page (title "Change wallet settings", what each owner action does, when, refusals, back link),
  Apps, Overview, Request labels, Pending upgrades' delay label, two error texts, two Audit titles (console-core
  `audit-words.ts`), 23 server texts (`actions.ts`, `scopes.ts`, `platform-keys.ts`, the client-proof helper page), the
  partner email's cancel line (admin `onChainPending`), the staff app's two hints and its copy of the two Audit titles
  (`apps/admin/public/app.js`, which a test keeps equal to console-core's). From the review of PR 184: "Someone else
  changed these wallet settings" (the refusal codes `nonce_moved`, `owner_nonce_mismatch`) became "These wallet
  settings changed meanwhile" / "changed since this was started", since any owner's Execute (or the partner's own
  other action) moves them too; the client-proof helper's "works only until these wallet settings next change (anyone
  proposing, cancelling or executing a change there, or making one at once)"; turning shared login off says users
  can't sign in through Journear's shared clients "to the apps sharing these wallet settings" (only those apps), on
  the page and the review page. Tests pin the name in every link, the
  page's header and notes, each changed server text, and that no text a partner reads on these pages says "scope",
  "timelock", "contract" or "nonce". The console preview's `owner` scope gains a ready change beside its waiting one.
- **Kept** (each with its reason in `wording.txt`): "On-chain owner(s)" (the defined term, D954); "Execute", "Ready to
  execute", "Propose: set the on-chain owners to your organisation's owners" (button names the notes quote); Pending
  upgrades' "contract" (that page is about Journear's contract); the partner's own contracts in the policy and label
  editors; OAuth's `scope=openid` in a client-proof refusal; refusals only a hand-made request reaches.
- **Left** (not done here): Usage's and Statements' "App or scope" and "Owner actions, scope s1" (billing rows: the
  statements' labels come from console-core `reports.ts` and are the issued statements' own, CSV and PDF included; a
  billing change of its own); the Audit details' keys ("scope id", "scope created": the record's field names in
  words); console-core `origins.ts`'s refusals ("only for test scopes in dev envs", shared with the API's developers);
  the rest of the on-chain notice emails (they name the scope by id for security contacts). The preview has no request
  labels route, so the Request labels tab has no screenshot (unit tests cover its text).
- **Docs**: `integration.md` (a one-line glossary: in the portal a scope is "wallet settings" and its page the Wallet
  settings page; "On-chain owners", the app tabs table, section 6), `partner-start-here.md` (Email login's step 2, the
  note, the glossary in "Journear, during the pilot"), `operations.md` (onboarding steps 8 and 10, "An owner who joins
  later", "Staff Propose origins"), `apps/console/README.md`. Developer docs (`api.md`, integration.md's reference
  sections) keep `scope`.
- Address impact: **none.** Console wording only; no contract, key, path or derivation change.

