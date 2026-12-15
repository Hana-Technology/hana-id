### D1078. The Sodax approvals plan accepted as recommended, and the two program reviewers named
- Date 2026-12-15 · Status: **decided by the Tech Lead 2026-12-15** (asked in chat; on the combined plan: "accept"; on
  decision 4: "the two reviewers: Ting Tze Chuen (Me / Tech Lead), Mark Jones (Hana Tech owner)") · Branch:
  `docs/program-review-procedure` · Follows D1007 (its decision 1, review not softening) and D1049 (piece 3 waits on
  this).
- **Decision.** The combined Sodax approvals plan (simpler approvals piece 6, reviewed program calls, merged with the
  Sodax swap rows; build pieces A to G, A first: one shared reader, the vault telling the window the user's own
  addresses, reviewed calls and the card, the fee row, the upgrade check, more networks, getting money back) is
  accepted, with decisions 1 to 3 and 5 to 7 as recommended:
  1. A swap whose result goes to someone else, in a live app: no card and a red line.
  2. Partner fees: a "Fee" row, with an amber line above 1%, once Sodax answers S2 (piece D); until then a swap with
     a fee stays red.
  3. A swap's deadline is at most one hour away, for every app, as the mainnet demo has.
  4. The two people for each program review: Ting Tze Chuen (the Tech Lead) and Mark Jones (Hana Tech owner). One is
     the reviewer, the other the second person who reads every source again. Agents may draft; they are neither. The
     Tech Lead approves each entry's name and wording.
  5. Watching for Sodax upgrades: the person-run check `scripts/check-reviewed-programs.ts` in deploy-check now (piece
     E), a watchdog probe once the watchdog's alert channel exists, and one switch per env
     (`approvalWindow.reviewedPrograms`) to turn the reviewed readings off.
  6. A review lasts until the next Sodax SDK version bump or any difference the check finds; no dated expiry.
  7. Networks: Base and Stellar first; each other network as its data is reviewed, with no new code (piece F).
- **The wording, as recommended** (the first option of each): W1 "Swap on Sodax"; W2 "Move USDC to Stellar"; W3 "−10
  USDC" with the row "Program: Sodax Asset Manager" and the whole address; W4 "+ at least 9.87 XLM", "On Stellar",
  "To: Your account" with the whole address; W5 "Fee", "0.05 USDC", "Part of the 10 USDC"; W6 "If it can't finish,
  Sodax sends your money back." (only if S1 confirms it); W7 "Journear can't check who gets paid."; W8 "This pays
  someone else, not you." then the whole address; W9 "The fee is 12% of what you send."; W10 today's red line,
  unchanged; W11 "Journear checks your programs before your users see them." With W1 a listed protocol's name may
  appear in a title, but only through a reviewed call, from Journear's own list and never from the request.
- **Still open.** The questions to Sodax, asked in writing (an answer is a lead to check, not a source): S1, an
  unfilled swap past its deadline (is it cancelled for the user, where the money lands, how long it takes); S2, the
  fee path (the contract's source, exactly `fee` to `receiver`, a mismatch with the approval, any cap or fee of
  Sodax's own); S3, a fill after the deadline; S4, upgrades (the 3-of-4 Safe's signers, no timelock, how upgrades are
  announced, who can upgrade the Stellar asset manager). The swap entries wait for S1. No entry or review note exists
  yet; they come with piece C's code. The procedure the two people follow is `docs/program-review.md`.
- **Why.** The pilot's red box is today on every Sodax swap and bridge, which Journear in fact reads completely for the
  mainnet demo; after this, on a Sodax screen red means "this is not the usual swap", which piece 3's buttons need.
  Each recommendation is the smaller, stricter option: one model for every app, one deadline rule, no dated expiry to
  keep up, and two named people so the four-eyes rule has someone to apply it.
- **Rejected.** A card with "They get" for a swap to someone else, or refusing it in the vault (it would block "swap
  and send to a friend"); the fee row now, on Sodax's docs and SDK alone; a 24-hour deadline for live apps; the switch
  alone, without the upgrade check; a 180-day review expiry; waiting to ship all of Sodax's EVM networks at once; the
  longer wording alternatives.
- Address impact: **none**.
