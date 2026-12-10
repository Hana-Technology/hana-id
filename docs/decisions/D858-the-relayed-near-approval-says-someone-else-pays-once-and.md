### D858. The relayed NEAR approval says "someone else pays" once, and its one real risk in amber
- Date 2026-11-18 · Status: **decided by the user 2026-11-18**; corrected by the coordinator the same day after an
  automated review (below); **confirmed by the user 2026-11-18** (PR 80 approved); the review amendments of PR 80
  amended while building, to confirm · Amends D723, D729, D809, D813, D814 · Built on
  `feat/plain-approval-wording` (from `next`), not merged, not deployed: `packages/core/src/decode/summary.ts`
  (`RELAYED_FEE`, `ApprovalSummary.noNearLeaves`, `actsAsYou`, code `acts_as_you`, `nearActions`' `noNearLeaves`),
  `packages/web/src/auth/render-approval.ts` (`nearDelegate`, `NEAR_DELEGATE_NOTES`); tests in
  `packages/core/test/approval-summary.test.ts`, `packages/core/test/plain-words.ts` (`ZERO_COST`) and
  `packages/web/test/auth/render-approval-near.test.ts` ("D858").
- Cause: the public stamps demo's screen said "someone else pays" three times (a fee row "paid for you by a relayer", a
  "NEAR leaving your account: None of your NEAR (the relayer pays…)" row, a blue relayer note), put the one real risk
  (the call acts as the user) at the end of a blue information box, and added a blue "This authorization doesn't
  name a network" note.
- Decision: a relayed NEAR action shows its headline as before; the network row; the fee row "Network fee: free for
  you. Someone else pays it." (it speaks about the fee only); when no NEAR of the user's leaves and Journear sees no
  token of theirs move, no "NEAR leaving your account: None of your NEAR…" row (it only repeated the fee row; NEAR the
  action attaches or sends is someone else's and keeps its own row, "NEAR it sends, paid by someone else"), otherwise
  that total row exactly as decided; for every relayed call to another account's contract, the amber line "This acts
  as you: {contract} can use anything you keep with it." ({contract} the receiver, an account id the decoder checked,
  as code); for a live app only, an amber "This approval could also be used on the real NEAR network if your account
  exists there." ("the NEAR test network" for a request that names mainnet); the test-app note as before. The blue
  relayer note and the blue network note are gone; who pays and the refund rule are in the folded details, with the
  expiry.
- Corrected 2026-11-18 (the coordinator, after an automated review of the first build): the first build showed one row
  "Cost to you: nothing. Someone else pays the fee." for a plain relayed call. A relayed call can move tokens the user
  keeps with that contract, so "nothing" was a safety claim Journear can't back; the row now speaks only about the fee.
  Rule: the window never says a request costs the user nothing, or moves none of their money, unless Journear fully
  knows its effect; today that is only the pinned demo check-in on EVM (D854), and on NEAR, where there is no checked
  list, never. A test scans every summary the unit tests build for such a claim against an explicit allowlist (the
  check-in's two lines).
- When the "None of your NEAR" row goes (`noNearLeaves`, computed in the summary, never by the page): relayed, on
  another account than the user's, every step in a line, explainable, no warning at all, and every action a Transfer
  (the relayer's NEAR, nearcore) or a FunctionCall that reads as a plain "use {contract} ({method})" (not a token
  transfer, permission or value-like method, D810 as amended, D811). Anything else keeps the "NEAR leaving your
  account" row exactly as decided (D723, D729): a token transfer or permission, a method whose name says it may move
  value, unreadable or non-standard arguments, steps left out of the lines, a call to a contract on the user's own
  account, account control, a stake or a burn.
- Never "Journear pays": the popup can't know who relays it (a partner may relay it itself, D813).
- Why the network line is dropped for test apps: the vault binds a test app's delegate action to testnet (D726, D729:
  the user's key, nonce and expiry on testnet; only FunctionCall and Transfer to a `*.testnet` receiver other than the
  user's own), so a copy run on mainnet calls an account that doesn't exist there and moves nothing (the residual is
  `docs/security.md` "Known open issues"). A live app's isn't bound, so its line stays, amber (a risk is never in a blue
  box, D853).
- After the independent review of PR 80 (2026-11-18): D729's residual stays accepted (a test app's signed delegate
  action could run on the real NEAR network about a year later if the user's implicit account exists there with the
  same key and a lower nonce; the test-app rule makes such a run call an account that doesn't exist there). So the
  test-app note no longer claims more than holds: it was "… Journear Passport won’t approve anything on a real network
  here. …" and is now "This app is a test version, so it works only with test money. Don’t keep real money in this
  account." That advice is what covers the user in the residual case: an account that holds no real money on the real
  network has nothing a replayed approval could take there.
- Adversarial check (concluded): the window makes no claim about what a relayed call does with the user's holdings;
  the amber acts-as-you line, which now leads its box instead of ending a blue one, says that it can use anything the
  user keeps with that contract, for every relayed call. A hostile page can't make the "None of your NEAR" row vanish
  for a request that takes the user's NEAR or tokens Journear can see: the summary decides it from the decoded actions,
  and every such case has a warning or a non-plain line. A transfer in a delegate action is the relayer's NEAR
  (nearcore `apply_delegate_action`). No fact was dropped: the refund rule and who pays are in the details, and the
  only row removed is the one that repeated the fee row.
- Address impact: none.
- Amended 2026-11-19 by D877: the fee row reads "Free for you. Someone else pays it." (capitalised, "Free for you." in
  bold after a check mark).
- Amended 2026-11-19 by D884: the fee row is no longer in the main view; it is first in the folded details and reads
  "Free. Sponsored by {App}." (the app named as an attribution: still never "Journear pays"). The details' heading is
  "NEAR transaction, sent for you" and the note "Someone else sends this for you, sponsored by {App}. They pay the
  network fee and any NEAR it attaches or sends. If an action fails, that NEAR comes back to your account. The actions
  run as your account."; the main view's "NEAR it sends, paid by someone else" row is "NEAR it sends, not from your
  account"; the total "None of your NEAR (someone else pays the fee and any NEAR it sends). Tokens it moves are
  yours." is "None of your NEAR. It can move tokens you hold." when the action holds a contract call, "None of your
  NEAR." otherwise. With the fee row gone from the main view, a plain relayed call gets its cost row back as "NEAR
  leaving your account: None of your NEAR." (D858 had dropped it only because it repeated the fee row).
- Amended 2026-11-19 by D885: for exactly Journear's reviewed NEAR calls (the stamps contract's `collect`, the demo
  guestbook's `add_message`, on the build's locked accounts, in the reviewed shape) the amber acts-as-you line goes, and so does D884's "NEAR leaving your account: None of your NEAR." row (their own lines say no money or tokens move):
  their reviewed code can't use anything the user keeps there. Every other relayed call keeps it. The rule above (no
  zero-cost claim unless Journear fully knows the effect) now names these calls beside the check-in.


Superseded by: `packages/core/src/decode/summary.ts` `FREE_FEE`, `packages/web/src/auth/render-approval.ts` `renderApproval`, `nearDelegate`, `sponsoredDetails`: Only in the folded details, first: "✓ **Free.** Sponsored by {App}." for both; "NEAR transaction, sent for you", "Someone else sends this for you, sponsored by {App}…"; "NEAR it sends, not from your account"; "EVM action, sent for you by Journear", "Sent by" (D884) (was: D858/D877: a free network fee in the main view's facts, "✓ **Free.** Journear pays it for you." (sponsored EVM) and "✓ **Free for you.** Someone else pays it." (relayed NEAR); the relayed details "NEAR transaction, fee paid by a relayer" and "Someone else (a relayer) sends this for you…"; "NEAR it sends, paid by someone else"; the sponsored details' "Paid by")
