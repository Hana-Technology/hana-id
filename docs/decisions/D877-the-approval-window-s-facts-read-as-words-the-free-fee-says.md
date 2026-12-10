### D877. The approval window's facts read as words; the free fee says "Free." first; the local network's short name
- Date 2026-11-19 · Status: **asked for by the Tech Lead 2026-11-19** (hand-testing the sponsored check-in: "can the
  'Network fee' section be revised? currently looks a bit odd esp in readability"); the details decided while
  building and amended after PR 101's review, to confirm; the fee and network rows as later changed by D884
  **confirmed by the Tech Lead 2026-11-23** (hand-tested: "yes first row network fee looks as you expected."; "confirm
  the batch"), the split at the end of "To confirm" · Amends D850 (its fee row's words), D858 (the relayed fee
  row's first letter) · Built on `feat/unbroken-address-copy`: `packages/core/src/decode/summary.ts` (`SPONSORED_FEE`,
  `RELAYED_FEE`, `rowValue`, `ApprovalSummary.freeFee`, the unknown-network texts), `packages/core/src/networks.ts`
  (`evmChainInfo`'s local label), `packages/web/src/auth/render-approval.ts` (the fee row's `fee-free` and
  `beside-danger`, `unixView`, `validUntilView`, `flags`, `price`, `offer`, the rows' `mono` values, `strong.words`),
  `auth/css/approval.css`; tests `packages/core/test/approval-summary.test.ts`, `evm-sponsored-approval.test.ts`,
  `networks.test.ts`, `packages/web/test/auth/render-approval-sponsored.test.ts` ("D877"),
  `render-approval.test.ts` ("D877"), `render-approval-near.test.ts`, the e2e specs' pinned rows.
- What was there: every value in the window's key/value rows was in the mono face (the design system's `.jp-kv dd`),
  sentences included ("none. Journear pays it for you.", "Local test network (Hardhat, Anvil)", a date, "none"), and
  the fee rows started in lower case.
- Decision: (1) in the approval window (`.request`), a row's words are in the text face, and every exact value is
  mono (`code.mono`), also inside a row's words: addresses, keys, account ids (also "identified by the account …"),
  hashes, raw data, amounts in units (wei, gwei, stroops, NEAR, a key's fee allowance, a pool's amounts), gas, nonces,
  chain ids (also in "chain …, account nonce …"), ledger numbers, block heights, unix seconds (after the readable
  time), signer weights, thresholds, flag bits (after their names), prices, offer ids and a memo. A bold amount stays
  mono; a bold sentence (`strong.words`: "All of it (the account is deleted)", "None of your NEAR (…)") is in the
  text face. Every row's text is exactly as before; only the faces changed. The consent screen and the other pages are
  unchanged. (2) The fee row's value starts with a capital on every kind: "Up to 0.000042 ETH", "Up to 0.00001 XLM",
  "A small amount of NEAR, from your account", "Less than 0.000001 ETH"; amounts exactly as before. (3) A fee the user
  doesn't pay: "Network fee: ✓ **Free.** Journear pays it for you." for a sponsored action, "✓ **Free for you.**
  Someone else pays it." for a relayed NEAR action (a partner may relay it, so it never says Journear there, D858): a
  check mark (decorative, `aria-hidden`), the first words in bold, in the same row; no box of its own. The mark speaks
  of the fee only, never of the request: it is in the success colour on a calm window and in the plain text colour on
  a window with a red box (a green mark beside a danger box would read as "safe"; colour matches meaning, D853).
  "Journear pays it" is true for every sponsored action: the popup accepts only this build's own relayer
  (`decodeSponsoredAction`). Neither says the request costs nothing (D858's rule; `ZERO_COST` still passes them).
  (4) Chains 31337 and 1337 read "Local test network" (was "… (Hardhat, Anvil)" and "… (Ganache, Geth dev)"); only the
  label changes; `TEST_EVM_CHAINS` and every real network's name are unchanged. (5) An unknown network reads "A network
  Journear doesn’t know (no. N)" / "A Stellar network Journear doesn’t know: …".
- Copy on the "Program" row (the Tech Lead's screenshot): none (D876 "to confirm" 2); the row follows D876's layout.
- Nothing shown or hidden changed, nor the order of anything, nor any warning's words.
- Address impact: none.
- To confirm: (1) which values are mono (the list above); (2) "Free." / "Free for you." in bold with the check mark in
  the row, rather than a box or a larger line; (3) the mark in the text colour on a window with a red box (amber
  windows keep the green); (4) both local chains named the same; (5) the capitalised fee and unknown-network values.
  **2026-11-23** ("confirm the batch"): (2) as moved by D884 and (4) ("Local test network") **confirmed by the
  Tech Lead** (hand-tested); still open: (1), (3) (a window with a red box) and (5).
- Amended 2026-11-19 by D884: a free fee is no longer in the main view; it is the first row of the folded details,
  "✓ **Free.** Sponsored by {App}." for both kinds (was "Journear pays it for you." / "Free for you. Someone else
  pays it."), with this decision's look kept there: the mark, "Free." in bold, words in the text face, the mark in the
  text colour on a window with a red box.


Amends: D850
Superseded by: `packages/core/src/decode/summary.ts` `FREE_FEE`, `packages/web/src/auth/render-approval.ts` `renderApproval`, `nearDelegate`, `sponsoredDetails`: Only in the folded details, first: "✓ **Free.** Sponsored by {App}." for both; "NEAR transaction, sent for you", "Someone else sends this for you, sponsored by {App}…"; "NEAR it sends, not from your account"; "EVM action, sent for you by Journear", "Sent by" (D884) (was: D858/D877: a free network fee in the main view's facts, "✓ **Free.** Journear pays it for you." (sponsored EVM) and "✓ **Free for you.** Someone else pays it." (relayed NEAR); the relayed details "NEAR transaction, fee paid by a relayer" and "Someone else (a relayer) sends this for you…"; "NEAR it sends, paid by someone else"; the sponsored details' "Paid by")
