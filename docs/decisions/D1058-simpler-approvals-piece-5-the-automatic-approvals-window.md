### D1058. Simpler approvals, piece 5: the automatic-approvals window gets More details
- Date 2026-12-14 · Status: **decided by the Tech Lead 2026-12-14; built on its PR** (not merged, not deployed; switched off in every env at merge; on for sandbox-dev only later, after the Tech Lead has seen the builder's screenshots) · Branch: `feat/approvals-simpler-consent`
- **Decision.** `simpler-approvals-spec.md` piece 5, behind its own manifest switch,
  `approvalWindow.simplerConsent` (default off, no manifest has it). With it on, the automatic-approvals ("Allow
  automatic approvals?") window shows a short main view and today's rows word for word inside one "More details" fold
  (the request windows' own fold, closed at first, always). The Tech Lead's answers of 2026-12-14 to the ten questions
  of the piece 5 design, all as recommended:
  1. The layout: red lines first, then the amber line, "Limits" (until, how many a day) moved to the top, then each
     network with its amounts and programs; today's rows word for word in "More details". **Yes.**
  2. Say in view that tokens have no limit, as a plain bold row ("Tokens  No limit"; Stellar "XLM and tokens  No
     limit"), not red and not amber (it is true of every policy: a coloured box would be on every window, and red
     would put "Allow anyway" on every one). **Yes.** A real token limit in policies is separate work (a roadmap line).
  3. Fold the actions' technical names; show per program a count and the address rule ("can send to anyone" stays in
     view, in red, with its number). **Yes.**
  4. The title stays "Allow automatic approvals?". **Keep.**
  5. The app's own label goes in the fold, attributed ("{App} calls this “…”."). **Fold.**
  6. "Not checked by Journear" after a program the app named, its short address kept in view. **Yes.**
  7. The shorter note (C2) in view; D116's full three sentences in the fold. **Yes.**
  8. The header keeps today's "From {App}" box in this piece (the request windows' tile and "Sandbox" badge would
     move the test-app note out of view). **Keep.**
  9. The switch `approvalWindow.simplerConsent`: off in every env at merge; on for sandbox-dev at a deploy after the
     Tech Lead has seen the builder's screenshots (it doesn't wait for piece 6). **Off at merge.**
  10. The wording: the recommended column, except C1, where the shortest alternative was chosen. **Approved.**

  The approved lines, verbatim:
  - N1 (new row under a network's amounts): "Tokens" / "**No limit**"; Stellar: "XLM and tokens" / "**No limit**".
  - N2 (one line per program, in place of one line per action): "2 actions: only to you or the programs listed here" ·
    "3 actions: **1 can send to anyone**" · "1 action: **can send to anyone**".
  - N3 (after a program the app named): "Not checked by Journear".
  - N4 (first line of the fold): "{App} calls this “Deposits”."
  - C1 (the amber line): "These won’t ask you again. Anything else still asks you."
  - C2 (the note): "You can stop this any time. Approvals {App} already has still work until they run out."
  - C3: "Signatures it may approve: 1 kind".
  - C4: "May let your account hold  1 token".
  - C5: "1 action: checked by Journear" (cannot appear today: the decoder list is empty).
  - T1: "Most it can send each time  0.001 ETH"; "Most it can send a day  0.01 ETH" (today's rows with "fees
    included" and the wei amount stay in the fold).
  - T2: "Requests a day  at most 50".
  - T3: "Until  … (about 12 h from now)".
  - T4: "Base (real money)" (the network number stays in the fold).
  - T5: the Stellar heading names the networks, "Stellar (test network); Stellar (real money)" (the passphrases stay
    in the fold).
  - Removed: "{App} at {website} wants Journear to approve some requests without asking you each time."
- **Why.** Today the end time and the buttons are never on the window's first screen (the plain window is 1,198 px tall
  at 420 × 680, a long one 2,424 px), so the facts that matter most are the ones read least. The main view keeps a short
  form of every row; the fold is the window as it was, so nothing is dropped. "No limit" because the limits cap the
  network's coin and the count, not tokens: without it, "0.001 ETH each time" reads as "the most I can lose". The fold
  sits above the buttons and is closed by default so no button can move under a still cursor before the guard releases
  (opening moves the buttons down, away from the pointer). Off at merge so the Tech Lead sees the screenshots first.
- **Never hidden** (in the main view for every policy, held by a test): the app's name and website; the shared-wallet
  line; the test-app or real-money demo note; both red lines (above the amber one); the amber line; "Until" with the
  date and "about … from now"; "Requests a day"; per network its name with "(real money)" or "(test network)", the coin
  amounts each time and a day (EVM), the fee limit (Stellar), "No limit" for tokens; every "Can also send to" address,
  whole, EVM typed-data verifiers that aren't programs included (security review of PR 388: they count as listed);
  a Stellar network Journear doesn't know with its passphrase (same review); every program's name (checked, or named by the app with its short address and "Not checked by Journear"); a
  look-alike's red words; per program the number of actions and, in red, how many "can send to anyone"; the number of
  signature kinds and of tokens to hold; the note; both buttons and the guard's line.
- **Not changed.** The Approve guard and its hint; the refusal; the header and the notes; what is decoded, signed,
  matched or bound by the consent digest; the policy id check; the answers and result codes; piece 3's switch (the view
  still marks itself `data-red`, the first red line still carries `RED_REASON_ID`; the two switches are independent).
  With the switch off the window's HTML is byte for byte as before (golden test).
- **Rejected.** The title "Let {App} approve some things for you?" (answer 4: new words, longer). The label in view
  (answer 5: it is the app's wording right above "Allow"; cost: "Auto-approving under {label} is on." later names
  something the person may not have read). A red or amber "No limit" (answer 2). The request windows' header (answer
  8, its own decision). The recommended C1 "Journear Passport will approve the things below without asking you.
  Anything else still asks you." (the Tech Lead chose the shortest). The spec's C2 "keep working" (answer 10). The fold
  below the buttons (a close that scrolls the page back could slide "Allow" to the pointer). Opening the fold for a red
  policy (D810: nothing a partner controls decides what is folded; the red words are in view anyway).
- Address impact: **none**.
