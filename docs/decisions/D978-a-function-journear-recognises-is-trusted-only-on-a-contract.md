### D978. A function Journear recognises is trusted only on a contract Journear knows (on its reviewed list or verified by it): elsewhere the red "can't check" line (NEAR: the amber "may move tokens" line) and no card rows
- Date 2026-12-08 · Status: **decided by the Tech Lead 2026-12-08** (after the review of PR 234): yes, unlisted
  tokens and NFT collections show the red "Journear can't check what this does" box; and option b, the red grant
  leads (below). After the re-review of PR 234 the Tech Lead ok'd its two sentences on 2026-12-08 ("ok on PR 234"):
  the can't-check line says the title is only the program's claim, and as a bullet under a grant it names the program
  in full (below); this closes the three reason-line proposals · Amends D974 (the card rule) and the reading of recognised functions under D808 and D810 · Uses
  D860's list and the verified contracts as "known code" · Built on `fix/unknown-contract-warning`:
  `packages/core/src/decode/summary.ts` (`knownContract`, `evmCall`, `unknownProgramLine`, `withClaimLine`, `sponsoredStep`, `exactMovement`,
  `evmCallMovements`, `typedData`'s permits, `stellarOp`, `stellarAuthWith`, `stellarOpMovements`, `nearAction`,
  `nearMovements`), `packages/web/src/auth/render-approval.ts` (`riskBox`: a bullet with its own rows sets its sentence
  in a block; `IdBook.rows(…, here)`: a sentence places only the rows it puts under itself) and `auth/css/approval.css`; tests `packages/core/test/approval-unknown-contract.test.ts`,
  `packages/core/test/known-for-tests.ts`, `packages/web/test/auth/approval-unknown-contract.test.ts`, the updated
  window tests, and the e2e specs `approval-glance`, `approval-summary`, `evm-sponsor`; screenshots by
  `apps/e2e/tests/approval-unknown-contract-shots.spec.ts` (`HANA_SHOTS_DIR`, Chromium).
- **The gap** (found in a review on 2026-12-08): the summary decided what a call does from its function selector
  alone. `transferFrom(you, attacker, 1)` sent to any contract read "Move 1 unit of an unlisted token from your account
  to …" with no warning, while `0xdeadbeef` to the same contract got the red "Journear can't check what this does".
  A selector is four bytes anyone can put on any function; the call runs as the user, so the contract's code can use
  every permission the user gave it (a router that pulls only from its caller), the coin sent, or anything it keeps for
  the user. Only the symbol and decimals came from the list; trust did not. The same held for every recognised EVM
  function (`transfer`, `approve`, `increaseAllowance`, `decreaseAllowance`, `transferFrom`, `safeTransferFrom` in
  all three forms, `safeBatchTransferFrom`, `setApprovalForAll`, `permit`, `deposit`, `withdraw`), for sponsored
  batches, for EIP-2612 and DAI permits signed for any contract, for Soroban `transfer` and `approve` on any contract,
  and (amber missing) for NEAR's standard methods on any contract. The worst cases read as a plain send or as only a
  spend line: no warning at all for `transfer`, `transferFrom`, `safeTransferFrom`, `decreaseAllowance`,
  `increaseAllowance(…, 0)`, `setApprovalForAll(false)`, `deposit`/`withdraw`, a Soroban `transfer`, and NEAR
  `ft_transfer`/`ft_transfer_call`/`nft_transfer`; since D974 (deployed 2026-12-08) several of them also showed a
  "What changes" card stating the amounts as complete. The warnings' gap is as old as the recognised readings (D808,
  2026-11-17); the cards' since D974's two passes. Live on sandbox-dev's test networks. The mainnet demo was never
  exposed: the vault refuses a test app's mainnet request before any window unless the mainnet demo can value it
  (`signing.ts` → `assessMainnetDemo`: on Base only Sodax's asset manager, or `transfer`/`transferFrom`/`approve` of a
  priced token; on Stellar only Sodax's asset manager and priced assets; NEAR mainnet always refused), and its tokens
  are on the reviewed list.
- **Decision (the smallest safe change; no new words):** a contract is "known" (`knownContract`) when it is on
  Journear's reviewed token list for that exact network (D860) or verified by Journear (`verified-contracts.ts`). That
  is trust in the contract and in whoever runs it, not a proof of its code: some of these contracts can be upgraded by
  their operator (a stablecoin's proxy, Sodax's contracts). On any other contract:
  - EVM (a transaction, or a call in a sponsored batch): the call keeps its sentence (title and lines, as a claim) and
    gets the red line "**Journear can't check what this does.** The title is only what the program says it does. It
    could take your money or tokens. If you're not sure, reject it." (`unknownProgramLine`; the middle sentence is the
    Tech Lead's wording of 2026-12-08). It leads the red box, except when the call itself makes a red grant ("No limit.
    … now or later."): then the grant leads in full and the can't-check line is its bullet, in full and naming the
    program (below). A batch of several calls keeps its one plain line ("Journear can't check what this does. It could
    take your money or tokens. …"): its title isn't one call's claim and no one program is named. Its amber spend line stays in the amber
    box; its grantee is written out. No card rows; coin sent with the call stays "and maybe more" under the red line.
    The summary is not "explainable": that only opens the details and drops the card. Auto-approve is unchanged: it
    matches the policy's exact contracts and selectors (`policy/match.ts`) and doesn't read this.
  - In a sponsored batch such a call takes an unknown call's place among the steps (review of PR 234): a grant at 2, a
    send to someone else at 1, anything else at 3, and it always counts as moving value, so it is never hidden behind
    "…and N more steps" ahead of an unknown call and never turns the left-out line amber (before: a send to yourself
    at 5, a take-back at 6 "moving nothing", `withdraw` at 4). NEAR the same: a standard method sending to yourself
    on a contract not on the list is at 3, not 5 (the review found the NEAR inversion older than this decision).
  - EIP-2612 and DAI permits whose verifying contract isn't known (or with no network): the same red line; the program
    its bullet names is the `verifyingContract`. Permit2 is unchanged (its canonical contract is known; the token it names is only data).
  - Soroban: a token call or an authorization entry on a contract not known: the same red line, no card; the bullet
    names the contract id. An authorization entry with no grant keeps its own lead "Journear can't check what this
    does (it approves an action Journear can't read). …" (follow-up D below).
  - NEAR: a standard method (`ft_transfer`, `ft_transfer_call`, `nft_transfer`(`_call`), `nft_approve`, …) on a
    contract not on the list gets D810's amber "This uses {X} ({method}). It may move tokens or NEAR you keep with
    {X}. …" line (the line every other NEAR call already gets) and no card. NEAR has no token allowances (NEP-141), so
    amber, as decided for NEAR's unknown calls.
  - Listed tokens and verified contracts: text and order unchanged. Two listed Stellar cases get the bullet's block
    layout (`span.risk-text`, a bullet with its own rows): spacing only.
  - A property test holds it: a recognised function on an unknown contract is never less cautionary than an unknown
    function on the same contract (3,000 random calls, 300 sponsored).
- **The red box's order** (review of PR 234; **the Tech Lead chose option b on 2026-12-08**; the other option, the
  can't-check line first and the grant as a short "Lets {spender} (not checked) take all your tokens from {token}"
  bullet, was not chosen and isn't in the code): for an unlimited `approve` or `increaseAllowance`, a
  `setApprovalForAll(true)`, an EIP-2612 or DAI permit with no limit and a Soroban `approve` with no limit, on a
  contract Journear doesn't know, the grant's approved sentence leads ("**No limit.** {spender} (not checked by
  Journear) could take all your tokens from {token} (an unlisted token), now or later. Approve only if you trust them
  completely.") and the can't-check line follows as a bullet. The re-review of PR 234 found that bullet too vague
  ("Journear can't check what it does"): an unknown program can choose a reassuring grant line, a verified spender
  ("Sodax Asset Manager (checked by Journear)") or the zero address, and "It could take your money or tokens" had left
  the screen. **The Tech Lead's wording (2026-12-08):** the bullet is shown in full and names the program: "Journear
  doesn't know the program {0x1111…1111}. It could take your money or tokens." (the program in the window's short
  form, whole in its row as in any bullet; on Soroban the contract id; for a permit the `verifyingContract`). A screen
  reader hears it as a whole sentence, "Journear doesn't know this program. It could take your money or tokens.": the
  page hides the short form from screen readers (D859) and a mention before the value's row gets no spoken pointer, so
  the shown sentence would be heard with a gap ("the program . It could …"). The warning carries that spoken form
  (`SummaryWarning.spoken`, new and optional); the bullet shows its sentence hidden from screen readers and the spoken
  one for them only. D859's rule is unchanged elsewhere. The
  ranking
  change: the page's `RED_RANK` puts `unlimited_spend` and `collection_operator` level with `cannot_explain` (1;
  they were 2), so the summary's order decides; the summary puts the grant first only in these cases
  (`withClaimLine`), and everywhere else its can't-check line was and is first (sponsored batches, Stellar
  transactions, typed data Journear can't read, `unknown()`), so those boxes are unchanged. D814's one box per colour
  holds (one red box, the lead in full, the rest as bullets, none dropped).
- **Consequences** (the Tech Lead's yes, 2026-12-08): every unlisted ERC-20 or Soroban token and every NFT collection
  now reads red (nothing is listed for collections yet, so D974's collectible card rows only show for a verified
  contract). The title read as fact above a box that says it can't be checked; three reason lines were proposed ((1)
  "It uses a program Journear doesn't know, so it may not do what it says."; (2) "The title above is only what the
  program says it does. Journear doesn't know this program."; (3) "Journear hasn't checked this program, so it could
  do something other than what's shown."). **Closed 2026-12-08** in favour of the Tech Lead's "The title is only what
  the program says it does." in the lead (above).

- **Known and accepted, or follow-ups** (the review of PR 234):
  - A verified contract that isn't a token still gets a token reading for a token selector (harmless: its real code
    has no such function and the call reverts). Accepted.
  - A Stellar asset contract (SAC) for an unlisted classic asset reads red although its code is the network's
    built-in one: overly cautious. Follow-up: treat a SAC (its address derived from the asset) as known code.
  - WETH is listed nowhere, so its `deposit`/`withdraw` read red. Follow-up: list WETH per network if wanted.
  - The consent window (auto-approve's policy screen) shows `transfer(address,uint256)` on a contract that isn't
    verified ("{name} · named by {app}") as plainly as on USDC. Follow-up for the consent-window redesign (not built
    here): consider the can't-check treatment there.
  - D: a Soroban authorization entry for a token call Journear did read, on a contract it doesn't know, with no
    grant, keeps the lead "Journear can't check what this does (it approves an action Journear can't read)": slightly
    inaccurate (it read the action; it doesn't know the program). Follow-up: give it the title sentence too.
  - The window (D859): a value the title names that a red box's lead and its bullet both name (the token of an
    unlimited approve) said "(written out above)" to a screen reader at the bullet, though its row is below the box.
    Fixed here: a sentence now places only the rows it puts under itself (`IdBook.rows(…, here)`), so the bullet says
    nothing, as any later mention before its row does.
- Not changed: what is decoded, what the vault checks and signs, the approval digest, the Approve guard, auto-approve.
  The summary's types gain one optional field, `SummaryWarning.spoken` (the bullet's spoken form, above); no new
  export. Noted, not fixed (fail-safe): a
  sponsored `increaseAllowance(spender, 0)` is "can't read" (the window refuses it).
- Address impact: **none.** No path, key or derivation changes.

