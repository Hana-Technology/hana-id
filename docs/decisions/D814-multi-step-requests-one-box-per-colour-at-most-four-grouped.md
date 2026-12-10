### D814. Multi-step requests: one box per colour, at most four grouped lines, amounts shown conservatively
- Date 2026-11-17 · Status: **decided by the user 2026-11-17** (after seeing the 100-action screen: "this looks crazy
  with so many rows, this will definitely confuse the user"); the details below decided while building, **confirmed by the user 2026-11-18** ·
  Built on `feat/approval-plain-summary`: `packages/core/src/decode/summary.ts` (`groupSteps`, `stellarStep`,
  `nearAction`'s steps, `displayUnits`, `nearDisplay`, `shortId`, the warnings' `short` forms),
  `packages/web/src/auth/render-approval.ts` (`riskBox`, `RiskItem`, `accountControlShorts`, the NEAR bullet forms),
  `auth/css/approval.css`; tests `packages/core/test/approval-summary.test.ts` ("D814"), web and e2e · Amends D809
  and D813.
- One box per colour. Every red item of a request is in one red box (announced, `role=alert`): the most serious in
  full, then each other red item as one short bullet ("Adds a full-access key (ed25519:cGfH…izuN)", "Calls a contract
  on your own account", "Lets 0x3333…3333 spend all of your tokens of contract 0x1111…1111"), an identical bullet
  said once with its count. Ranks: account control (the banner, then each control line) > raw or unreadable > no-limit
  spend, collection operator, Permit2 look-alike > own-contract call or burn > left-out steps that move value > the
  rest. No red item is dropped. Amber items likewise share one amber box. A key, address or account id in a bullet is
  cut recognisably (a prefixed key keeps its prefix and 4 + 4 characters, anything else its first 6 and last 4); the
  whole value is in the lead (when it leads) or in the details. The info notes, the test-app note and the mainnet demo
  banner stay as they are (the demo banner keeps its own box: its balance line updates in place).
- What it does: at most four lines, steps grouped by everything a line says about them except an amount that is
  summed: never two recipients, assets, contracts or methods in one group. Each group says its count and its exact or
  bounded total ("Send NEAR to your account, 99 times (less than 0.000001 NEAR in total)", "Send 6 XLM to G… in 3
  payments", "Use c.testnet (a), 2 times (attaching 1 NEAR in total)"); groups whose line has a per-step amount
  repeat it ("3 times: offer to sell 5 XLM for at least …"). Order: control changes, value to others (the chain's coin
  first, then the largest total), approvals and grants, contract calls, other value (trust lines, sponsorship,
  claims, stake), moves to the user's own account, the rest. A group to someone else is always above any group to
  the user's own account. With more than four groups the fourth line is "…and N other steps: see the details." and
  the box gets a bullet: red when a left-out group moves or grants value or changes control, amber otherwise. The
  largest amount to others is never left out (when control groups fill the lines, the last of them gives way: control
  changes are always in the red box anyway); approvals and control changes always have their bullet even when not in a
  line. Amended after an automated review: room for the largest amount to others comes from the lowest-priority
  visible group that isn't a control change or a grant (the rest, then moves to the user's own account, then calls);
  only when every visible line is a control change does the last of them give way. Every left-out control change,
  grant and value to someone else then gets its own red bullet naming its key, spender or recipient ("Not in the
  lines above: …"), besides the collective "steps not listed" one. Step lines name what tells two steps apart (a
  signer change names the signer, an approval its spender), and Stellar steps group only when their operations are
  identical. A single-step request reads as before.
- Amended after the review of 5ef13452: a control change's key, signer or address is never cut. A NEAR key change
  names the whole key in its line and headline ("add the full-access key ed25519:… to your account", "remove the key
  …"), a global contract change names the contract, and every control bullet and every "Not in the lines above"
  bullet carries the whole value (long values wrap, as code text). A spender in a bullet is its whole address, after
  its verified name or marked "(unverified)". No bullet is cut any more; identical bullets merge only when their full
  texts match. Value to others carries its native-coin amount for the ranking (path payments, account creation,
  claimable balances, offers selling the coin), so a 1,000,000 XLM path payment outranks a 1 XLM payment group. A
  buy offer's received amount rounds down and its cost up; a clawback or a token transfer reaching the user rounds
  down. A left-out approval of 0 reads as taking a permission back.
- Amended by the Tech Lead (2026-11-17, after seeing the 100-action screen show the same key twice): a control bullet
  is dropped when its step's own line is in view, as that line names the same key, signer or address in full. The
  match is on the step (its operation or action), not on similar text: the summary reports which steps its visible
  lines show (`shownSteps`: the headline of a single-step request, or every step of a visible group), and the page
  drops only the control bullets of those steps. The box's lead (the banner) always stays, and the box may then hold
  only its lead. Bullets for steps not in the lines ("Not in the lines above", the steps-not-listed bullet) always
  stay, as do bullets that say more than the line: the removal of the user's own Journear Passport key (the line
  names the key, not whose it is), a burn or an own-contract call, and every spend or grant warning (its amount is in
  the bullet, not the line). So every control change is named in full at least once above the fold, and the key of
  the 100-action case exactly once (tested as a property in the web tests).
- Amounts (all chains, in the summary, its totals and the amount figure): exact up to six decimals; below 0.000001
  "less than 0.000001" (received: "a tiny amount (less than 0.000001)"); otherwise "about N" with six decimals, rounded
  up for amounts that leave the user and down for amounts the user receives. A non-zero amount is never shown as 0.
  The exact figure is in the details. The totals ("NEAR leaving your account", "XLM leaving your account") follow it,
  and per-step amounts appear only in the group lines.
- Amended 2026-11-17 (branch `feat/evm-sponsored-approval`, the leftover Low of PR 65's review), decided while
  building, **confirmed by the user 2026-11-18**: a Stellar `setOptions` that sets the account's own key's weight to 0 keeps its bullet "Sets your
  own Journear Passport key’s weight to 0: you lose control of the account" even when its step's line is in view, as
  NEAR's removal of the user's own key does: the line ("set your own key’s weight to 0") doesn't say the user loses
  control (`render-approval.ts` `accountControlItems`' `keep`; test `render-approval-sponsored.test.ts`). Any other
  weight drops its bullet as before. After PR 72's review: every signing-threshold change keeps its bullet too, "Changes
  the signing thresholds: wrong values can lock you out of the account", since whether new thresholds lock the user out
  depends on the account's current signers and weights, which the request doesn't carry.
- Why: the Tech Lead's audience; a long numbered list or a stack of red boxes hides the one fact that matters.
- Address impact: none.


