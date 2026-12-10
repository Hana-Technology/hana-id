### D811. Plain warnings for requests that let someone spend the user's tokens
- Date 2026-11-17 · Status: **decided by the user 2026-11-17**; the detection rules, thresholds and wording
  **confirmed by the user 2026-11-17** · Built: `summary.ts` (`spendWarning`, `PRACTICALLY_UNLIMITED`, `PERMIT2_ADDRESS`).
- Decision: "This lets {spender} spend up to {amount} …, until it is used up or you take the permission back." (amber),
  or, at or above the type's max ("with no limit") or with no practical limit, "This lets {spender} spend all of your
  {token}, …, until you take the permission back. Approve only if you trust it completely." (red). No practical limit
  (amended after the security review): 10^27 of the smallest units for a token Journear doesn't know (a billion whole
  tokens even at 18 decimals, below 2^96), more than a trillion whole tokens for a pinned one (more than its supply).
  Raw amounts carry thousands separators. A Soroban `approve` from another account says whose tokens, never "your". The spender
  is named when it is on Journear's verified-contracts list for that chain ("Sodax Asset Manager (0x…, verified by
  Journear)"), else shown as its address, "an address Journear hasn’t verified", or "(the zero address)". An amount of
  0 is a revoke: a plain headline ("take back … permission"), no warning, except an ERC-20/721 `approve(spender, 0)`
  on a contract not on the pinned list with a spender other than the zero address: ERC-721 shares the selector and
  item 0 exists, so it reads "change {spender}'s permission" with an amber line saying it may let them take item 0.
  Covered: ERC-20 `approve` (which ERC-721's `approve` shares: for a token Journear doesn't know, the warning adds "If
  the contract is an NFT collection, it lets them take your item {n} instead."), `increaseAllowance` ("a further"), `permit` sent as a transaction when the owner
  is the user; ERC-721/1155 `setApprovalForAll(true)` (red: every item, now and later); EIP-712 typed data, strictly:
  EIP-2612 `Permit` (exactly its five fields in order, exactly two types, a `verifyingContract`, all checked), DAI's `Permit`
  (`allowed: true` is no limit), and Permit2's `PermitSingle`, `PermitBatch`, `PermitTransferFrom` and
  `PermitBatchTransferFrom` (domain named "Permit2", no version, Permit2's canonical contract
  0x000000000022D473030F116dDEE9F6B43aC78BA3, exactly three types with their exact fields); a Soroban SEP-41
  `approve(from, spender, i128, u32)`, at the top or anywhere in an authorization tree (i128's max is no limit); NEAR
  NEP-178 `nft_approve` (amber). Typed data that calls itself Permit2 for another contract gets a red "This calls
  itself Permit2, but it isn’t for Permit2’s contract" line; any other typed data with a permit-like name or a
  `spender`/`operator` address field gets "This may be a permission to spend your tokens, in a form Journear can’t
  check". Permit2's witness transfers (`PermitWitnessTransferFrom`, `PermitBatchWitnessTransferFrom`: its domain, the
  four fields of the plain transfer, then one witness field) get the spend warning for each token and amount (a
  certain one-time spend) and stay unexplained (an amber "can't tell" line), since the witness is the app's own data.
- Token amounts: only a token on the pinned, reviewed list (`MAINNET_DEMO`: USDC and EURC on Base; XLM, USDC and EURC
  asset contracts on Stellar's public network) gets a symbol and decimals; any other amount is shown as signed, "in the
  token’s smallest units", of "tokens of contract 0x…". A contract's own `symbol()` and `decimals()` are its claim.
- Not covered: Uniswap-style routers, Permit2's `approve` transaction, NEAR `ft_transfer_call` receivers' later moves.
  A token transfer or approval authorized inside a Soroban contract creation is listed and warned like any other
  (D810, final review).
- After the second security review: an ERC-1155 `safeBatchTransferFrom` of up to five kinds lists each item and how
  many ("Item 7: 1,000"); `withdraw(uint256)` names its amount ("withdraw 1,000 (smallest units) from contract …");
  a generic call that sends the chain's coin says so in the headline ("…(deposit), sending it 0.1 ETH"). Amounts are
  grouped by thousands; item ids never are.
- NEP-413 (amended after the security review): the headline is neutral, "{App} wants you to sign a message for
  {recipient}", with the message and the recipient lines in view.
- Address impact: none.

- Amended 2026-12-08 by D974's second pass (the Tech Lead's "go"): the same warnings in shorter sentences, every fact
  kept, same colour and trigger: "No limit. {spender} could take all your {token}, now or later. Approve only if you
  trust them completely." ("No real limit." for no practical limit), and "{spender} can take up to {amount}, until
  they've used it all or you cancel it elsewhere."; the collection and NEAR `nft_approve` lines likewise. The short
  bullets are unchanged.

