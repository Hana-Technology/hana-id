### D809. Every warning is always visible, never folded, never hideable
- Date 2026-11-17 · Status: **decided by the user 2026-11-17**; the list below **confirmed by the user 2026-11-17** ·
  Built: as D808.
- Decision: outside the fold, always, the red banners and lines first, right under the headline (nothing a partner
  sizes, such as the number of operations, can push them down; amended after the security review of 2026-11-17): the
  app's name, logo and origin; the account line; recipient and amount
  ("Sends", "NEAR leaving your account"); the network fee line; every red banner and danger line that exists
  (Stellar and NEAR account control with each operation's or action's own line, now above the details while the
  operation keeps its red frame inside them; a call to a contract on the user's own account; a global contract's burn;
  raw signing; D48, D52, D110, D723); the new spend warnings (D811); the "Journear can't explain" line (D810); a
  NEP-413 recipient with its mismatch and look-alike lines; the network as checked or "as the app says" (D726) and
  "isn't tied to one network" or "one chain" (D35; typed data's line reworded "This signature isn’t tied to one chain:
  it may be valid on any of them."); the test-app note and the whole mainnet demo block (D428, D492); the contract next
  to any function name; the overflow note on any box in view; the out-of-policy reason. Also kept in view, decided
  while building: a Stellar memo (an exchange tells deposits apart by it, so a changed memo can credit someone else),
  a signed message's text, who pays a fee-bump's fee (a summary line), an extra-preconditions warning, the NEAR relayer
  and network notes. Steps that move or grant value or change who controls the account (payments, path payments,
  offers, claimable balances and claiming them, merges, pool operations, contract calls, token transfers and
  approvals, trust lines, sponsorships begun or revoked; every NEAR action but account creation: transfers, every
  function call (one with no deposit can still move tokens held in that contract), key, stake and contract changes)
  are listed first. Since D814 (the Tech Lead's decision after seeing the 100-step screen) the steps are grouped in at
  most four lines, with a red or amber line for any left out; the numbered list (up to 20 value steps, then five
  others) it replaced is history. A
  Stellar transaction with such steps on the user's account says "XLM leaving your account: up to N" (payments,
  account creation, a path payment's most paid, offers selling XLM, a buy offer's most paid, claimable balances;
  "all of it" for a merge; contract calls and pool deposits can take more, which it says), as NEAR's total does.
  Anything left out of the list makes the request not explainable (D810) and says so (amended after the second
  security review of 2026-11-17). Colours of the risk lines: red where the unreadable part could move value or
  control with no visible bound, amber otherwise (D810).
- Address impact: none.
- Amended 2026-12-07 by D974: the order is now the title, the red box, the amber box, the "What changes" card, the
  facts; every item of this list stays above the fold, except two that move into it with D974's reasons: a "can't
  check" line's bracketed reason (D810), and a listed token's contract and "real token" sentence (D859). The account
  line is a row among the facts ("Your account").


Amends: D110, D723
