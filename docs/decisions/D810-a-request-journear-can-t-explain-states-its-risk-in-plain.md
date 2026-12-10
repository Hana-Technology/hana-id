### D810. A request Journear can't explain states its risk in plain words; the details always start folded
- Date 2026-11-17 · Status: **decided by the user 2026-11-17**, **amended by the user 2026-11-17** (the details always
  start folded, raw signing included; first built as "open when Journear can't explain, never foldable for raw
  signing"), confirmed with that amendment · Built: `summarizeApproval`'s `explainable`, `cannotTell`,
  `stepsNotListed`, the `raw_signing` line; `render-approval.ts` `detailsSection`.
- The Tech Lead's reasoning, in their words: "if we open automatically when we can't explain the request in plain words
  or it's too many steps or raw signing, what makes you think that the user knows what they're looking at? I think
  it's better to hide and then clearly state the risks. If we just expand and show everything it makes the user even
  more confused."
- Decision: the technical details always start folded, in every case, and the user can always open them ("Show
  details"). Every case that used to open them carries a plain risk line above the fold instead, standing on its own
  (texts reworded under D853 on 2026-11-18, branch `feat/plain-approval-wording`: one shape, "Journear can’t check
  what this does[ (why)]. {the risk} {ending}", red ending "If you’re not sure, reject it.", amber ending "Approve only
  if you expected this from {App}."; "Technical details are below" is no longer said as advice, the details stay one
  tap away):
  - can't explain: "Journear can’t check what this does[ (why)]. It could take your money or tokens. If you’re not
    sure, reject it." (red), or the same with the amber ending;
  - a message that isn't text: "Journear can’t check what this does (the message isn’t readable text). Approve only if
    you expected this from {App}." (amber; since D886's note of 2026-11-23 "Journear can’t read this message, so it’s
    shown below in its raw form. Approve only if you expected this from {App}.", "Superseded or amended");
  - steps left out (D814): "Journear can’t check everything this does (it does N things at once and not all are
    listed here). Approve only if you expected this from {App}." (amber), or, when a left-out step moves or grants
    value or changes control, "… Some of the steps left out move money or tokens, or change who controls your
    account. If you’re not sure, reject it." (red);
  - raw signing: headline "{App} wants you to sign something Journear can’t read", line "Signing this could hand over
    your whole account and everything in it. Reject it unless you know exactly why you’re signing." (red; it replaces
    the older raw line in the window);
  - in the same family (reworded under D853): a malformed NEAR token call "Journear can’t check what this does (it
    uses {method} on {contract} in a non-standard way). …" (red); typed data that calls itself Permit2 for another
    contract "Journear can’t check what this does. It says it’s Permit2, a well-known way to let others take your
    tokens, but it isn’t the real one. It may be a scam. Reject it unless you know exactly why {App} needs it." (red;
    it keeps its own advice, after the review of PR 80); a possible permit
    "Journear can’t check what this does (it may be a permission for someone else to take your tokens). Approve only
    if you expected this from {App}." (amber); the internal fallback "Journear can’t check what this does (it couldn’t
    read this request). It could take your money or tokens. If you’re not sure, reject it." (red);
  - an unreadable offer price, a pool deposit or withdrawal, a Soroban call's extra authorizations keep their own
    lines too.
- Colours: red where the unreadable part could move value or control with no visible bound (raw signing; an unknown
  contract call on EVM, NEAR or Soroban, with or without value; `multicall`; an ERC-1155 batch too long to list;
  unexplained typed data; a Soroban call or authorization entry with extra authorizations; a Soroban contract
  creation that holds any authorization or runs a constructor, every call it authorizes listed in its own line;
  left-out steps that move value); amber otherwise (contract creation on EVM, whose value is shown; Soroban creation
  with neither, or code upload; a pool operation, whose amounts are shown; a
  conditional claim; an unreadable offer price, whose amount is shown; a Permit2 witness transfer, whose spends are
  warned about; a message that isn't text; left-out steps that move nothing).
- Final review (2026-11-17): every early return in the summary was checked under the always-folded rule for a fact
  that only the opened details used to show and that is now neither listed nor warned in red. Fixed: a Soroban
  contract creation's authorizations (above), and a NEAR function-call key's fee allowance, now in its line ("…,
  spending up to 0.25 NEAR on fees", or "with no limit on the NEAR it spends on fees"). The rest keep a visible line or
  a red warning for anything that decides what the user gives up.
- Trade-off, the Tech Lead's: the technical facts are one tap away, not on screen, for exactly the requests Journear
  can't explain; the risk is stated in plain words instead.
- The rule (the security review of
  2026-11-17): when the summary can't carry every term that decides what the user gives up, the request is not
  explainable. Not explainable: an EVM call with
  an unknown selector, too-short data, a known selector whose arguments don't decode, `multicall`, and contract
  creation; typed data other than D811's permits; a message that isn't plain text (shown as hex); a Soroban call or
  authorization that isn't a SEP-41 token `transfer` or `approve` with exactly their argument types; any Soroban call
  or authorization entry whose authorizations hold anything besides exactly that call (same contract, function and
  arguments) with nothing under it, each such other call said in a line of its own ("It also authorizes sending …");
  contract creation or code upload on Stellar; a liquidity pool deposit or withdrawal (the request names the pool, not
  its two assets; its amounts are said); a claimable balance with a conditional claimant; an offer whose price isn't
  two positive integers (never divided by); a list of steps that leaves any out (D809); an ERC-1155 batch of more than
  five kinds of item; a NEAR function call whose arguments aren't strict JSON or whose method name can't be shown as text; raw.
  Explainable, each with its deciding terms in the summary: Stellar payments, account creation, path payments (the
  most paid, the least received), offers (the least a sell returns, the most a buy costs, at the offer's price, and
  which existing offer it changes), claimable balances (who can claim), trust lines and the rest of the classic
  operations (D110); a NEAR function call with JSON arguments ("use {contract} ({method})", the Tech Lead's example), its
  arguments folded (an accepted trade-off). The summary is total: if building it fails on any value the decoders let
  through, the request gets "{App} wants you to approve a request Journear can't explain" with a red "Journear
couldn’t read this request. Reject it unless you are certain.", not explainable (reworded under D853: "{App} wants you
to approve something Journear can’t read", with the red fallback line above). Every summary the unit, renderer and
e2e approval tests build is checked never to be that fallback, so the catch can't hide a bug.
- Amended 2026-11-17 (branch `feat/evm-sponsored-approval`, after an automated review; decided while building,
  **confirmed by the user 2026-11-18**): a NEAR call to a standard value-moving method (`ft_transfer`, `ft_transfer_call`, `nft_transfer`,
  `nft_transfer_call`, `nft_approve`) whose arguments aren't exactly the standard's shape (its keys and no others, an
  amount a canonical decimal string, account ids valid, a memo or message a string or null as the standard has it, an
  `approval_id` a u64) is no longer the plain "Use tok.testnet (ft_transfer)" line: the contract may read such arguments
  leniently and move tokens the summary didn't show (a parser differential). It reads "Use tok.testnet (ft_transfer)
  with arguments that don’t match the token standard", is not explainable, and gets a red line naming the method:
  "Journear can’t tell what this request does: it calls ft_transfer on tok.testnet with arguments that don’t match the
  token standard exactly. It could move your money or tokens. …" (it replaces the generic red line). Any other NEAR
  call with JSON arguments stays explainable, as decided above (it names the contract and the method), but one whose
  method name contains `transfer`, `withdraw`, `approve`, `send`, `swap`, `execute`, `burn`, `remove_liquidity`,
  `unwrap`, `claim`, `redeem` or `stake` (anywhere, so `storage_withdraw` and `unstake` too) or starts with `mt_` (the
  multi-token standard), and doesn't start with `get_`, `view_`, `is_` or `has_` (read calls), gets an amber line, code `may_move_tokens`: "This calls {method} on
  {contract}: a call like this may move tokens or NEAR you hold with that contract. Approve only if you expected it."
  (once per method and contract). Built: `summary.ts` (`NEAR_STANDARD_METHODS`, `nearStandardShape`,
  `NEAR_VALUE_METHOD`); tests in `approval-summary.test.ts` (each malformed shape, the pattern list, grouping and
  `shownSteps`) and `render-approval-sponsored.test.ts`.
- Why the NEAR/Soroban difference: a NEAR action carries the NEAR it moves in the action itself (the visible "NEAR
  leaving your account"), and its arguments are JSON the user can read when opened; a Soroban call's authorization tree
  can move tokens the summary can't weigh. **confirmed by the user 2026-11-18 (with D808–D813)**.
- Address impact: none.
- Amended 2026-12-07 by D974: the visible line drops its bracketed reason ("Journear can't check what this does. It
  could take your money or tokens. If you're not sure, reject it."), its first sentence in bold; the reason is in the
  fold as "Why Journear can't check it: {reason}". The colours, the risk and the ending are unchanged.
- 2026-12-08 (D974's second pass): its lines are unchanged; a request it covers still gets a card only with "and
  maybe more" under its line. The spend lines it sits beside are shorter (D811's amendment).


Superseded by: D886's note of 2026-11-23; `packages/core/src/decode/summary.ts` `unreadableMessage`, `packages/web/src/auth/render-approval.ts` `message`: One amber box: "Journear can’t read this message, so it’s shown below in its raw form. Approve only if you expected this from {App}." (still amber; the window's own line is gone) (was: D810: a message that isn't text: "Journear can’t check what this does (the message isn’t readable text). Approve only if you expected this from {App}." (amber), with the window's own line "This message isn’t readable text, so it’s shown in its raw form." under it)
