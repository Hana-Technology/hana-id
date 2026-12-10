### D970. Passport Home's "Show my addresses": one Home derive under the move's limits, accepted for testnet; the address-shape rule to reach the app's own name in the sign-in, approval and export windows (not policy labels); the mismatch warning keeps sending users to the app's support team for now
- Date 2026-12-04 · Status: **decided by the Tech Lead 2026-12-04** ("agreed", to each of the three recommendations
  below, about the change in PR 201, D967 item 6); extended 2026-12-04 and worded 2026-12-07 by the Tech Lead (dated
  lines below) · Built: items 2 and 3 and both later decisions on `fix/app-name-windows-and-support` (PR 207, not
  merged, not deployed); item 3's later wording (Journear's own support channel) is not built · Docs: `mainnet-readiness.md` (row 1.10), `roadmap.md` (two rows under
  "Next" and "Later"), `security.md` (Home's known limits, the rule's reach), `integration.md` (the Support ID item: a
  line on forwarding mismatch reports) · Relates to D85, D461, D529, D540, D541, D605, D925, D967 · Number note: D969
  is reserved by an open contract branch; D970 appeared on no remote branch on 2026-12-04.
- Decided:
  1. **Cost.** Each "Show my addresses" spends one Home derive: one MPC request, relayed from the Home pool (a
     `create_session_and_derive`, `POST /v1/home/login`), counted like any Home derive. It shares the limits of moving
     a wallet (`apps/api/src/home/login.ts`): 3 an hour per wallet; 10 an hour and 20 a day per person; 10 an hour per
     IP address; 500 a day per environment by default (`HOME_DERIVES_PER_DAY`; 0 stops every derive, D529), an
     identity with no directory row held to a fifth of that (D540). **Accepted for testnet.** Staff watch
     `home_budget_high` (written when a day's derives reach 80% of the ceiling, D541). The real costs and limits are a
     mainnet-readiness question: row 1.10 (provisional thresholds) now names them, beside row 1.20 (who pays for Home
     derives).
  2. **The "no address-shaped text" rule** (D967: an app name shaped like a wallet address reads "Unnamed app") **is
     to be extended to the requesting app's own name in the sign-in, approval and export windows**, as a follow-up,
     not yet built. **Not extended to partners' auto-approve policy labels**, because an honest description may need
     to name an address. Device labels and email-sharing entries are left as they are.
  3. **Where a mismatch is reported.** Passport Home's mismatch warning sends the user to support with their Support
     ID; for now that means the app's support team, as the Support ID card already says (on a wallet several partners
     share, D925, the card names Journear's support instead). The partner guide gets a line asking partners to
     forward any address-mismatch report to Journear at once (`integration.md`, the Support ID item). Journear's staff
     are alerted automatically in any case (the `home_address_mismatch` event, D967). When Journear has its own
     support channel for end users, the warning's wording switches to it (a roadmap row). On a wallet several
     partners' apps share, both mismatch messages follow that wallet's Support ID card and name Journear's support
     (2026-12-07, below).
- 2026-12-04, the Tech Lead (extending item 2): the rule also covers the email-sharing window (the requesting app's
  own name there too), and the app-name rule refuses such a name when an app is named or renamed (the API, the
  console's Branding page, the platform API, the operator CLI), so a partner is told at save time rather than by a
  user; a name stored before it is never rewritten. The scripts written without spaces between words count as spaces
  for the 40-character run by their letters only: their digits (Han `〇`, Thai `๐`, Myanmar `၀` and the rest) stay in
  the run, so an address with its zeros swapped for them is refused again, while names in those scripts still pass.
- 2026-12-07, the Tech Lead ("OK on PR207"), three wording decisions:
  1. On a wallet several partners' apps share (D925), the mismatch warning ends "…If you're unsure, contact Journear
     support with your Journear Support ID." and the stopped message "…Nothing was shown. Contact Journear support
     with your Journear Support ID.", as that wallet's Support ID card says; every other wallet keeps "the app's
     support team".
  2. The console's and API's refusal reads exactly "The name can't look like a wallet address. Add spaces or choose
     another name."
  3. A hidden name reads "Unnamed app" in a heading and in the "From …" and "… at {website}" lines, and "this app"
     ("This app" at a sentence's start) inside a sentence: "You can go back to this app", "These are this app's
     words, not Journear's.", "Sponsored by this app.", "Approvals made under these rules go to this app.". The
     windows' existing words for an app with no name ("the app") take the same form.
- 2026-12-07, the Tech Lead: in a frozen organisation, the console's Branding note no longer sends anyone to a dead
  end ("Rename it." or "Ask an owner to rename it.", when nobody can rename it until Journear unfreezes it). Every
  member of a frozen organisation, owners included, sees a third wording, the Tech Lead's choice on PR 223 ("ok,
  shorter"): "Users see this name as “Unnamed app” because it looks like a wallet address. Contact Journear." The
  reason stays in the line under the name, already there: "The name can’t be changed while Journear has frozen the
  organisation." for an owner ("Only owners can rename the app." for a viewer); the rename field is hidden, as before.
  The page reads the organisation's status it already has (no new endpoint). The same branch makes an app's name wrap
  wherever the console shows it as a heading or a line (a long unbroken name, such as an address, made the page scroll
  sideways at phone width). Built on `fix/frozen-org-note` (`UNNAMED_NOTE_FROZEN` in
  `apps/console/web/src/pages/app/Branding.tsx`), not deployed.
- No code or user-facing text changes in the branch that recorded this; the follow-ups are separate builds (PR 207).
- 2026-12-08: **deployed to sandbox-dev** (PRs 205, 207 and 223, in `develop` @ `11f0c820`; `operations.md` "What
  sandbox-dev runs").
- Address impact: **none.** Limits, a display rule and support wording; no path, key or derivation changes.

