### D1089. The Sodax partner fee row built from Journear's own reading of the intents contract
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (relayed via the hana-id-decisions session: build
  the Fee row now from our own reading of the Intents contract, without waiting for Sodax's S2 answer, on five
  conditions); points 4 to 6 below were chosen while building and **confirmed by the Tech Lead 2026-12-16** (relayed via the hana-id-decisions session: the row's words approved as written, no "On Sonic", the percentage out of amount + fee rounded up to two decimals) · Branch:
  `feat/sodax-fee-row`
- **Decision.** Piece D of the Sodax approvals plan (the "Fee" row and the amber line above 1%) is built now, before
  Sodax answers S2. This amends D1078 decision 2 ("once Sodax answers S2"). The basis is the intents contract's own
  source, not Sodax's docs or SDK (D1078 rejected those as sources):
  1. **What was read.** The implementation `0x6695855f185e917b593d29b49fffeca02df6b512` behind Sodax's intents proxy
     `0x6382D6cc…F96ef` on Sonic, its source as verified on Sonicscan (exact match; solc v0.8.33+commit.64118f21,
     optimizer 200 runs, EVM prague, no via-IR). The fee is pulled on top, in the input token (`inputAmount + fee`,
     Intents.sol 145); exactly `fee` goes to `receiver`, only on the fill that completes the intent (242 to 251); the
     solver gets `inputAmount` (248) and all the output goes to `dstAddress` (229); there is no cap and no fee of
     Sodax's or the solver's own, and nothing checks the fee against anything; a cancel pays the receiver its share of
     any part already filled and refunds the rest, fee included, to the intent's source (184 to 196); in an array
     envelope a fee entry is taken while the fee taken so far is fee 0 to the zero address (IntentDataLib.sol 93),
     so the first entry that isn't all zero counts (`[fee(0, 0), fee(x, r)]` pays the second) and later ones are
     ignored; an unknown type byte is ignored (84). The reader refuses every array.
  2. **The code is the recorded code** (condition 1). On 2026-12-16, by public read-only calls to both of the
     record's Sonic providers (`rpc.soniclabs.com` at block 84,164,689 and `sonic-rpc.publicnode.com` at 84,164,692,
     both chain id 146): the proxy's EIP-1967 implementation slot holds `0x6695…b512` on both; `eth_getCode` of that
     address gives the same 12,467 bytes on both, whose keccak256 is `0xf5b99b66…cdce4dd`, the hash
     `docs/operations.md` and `scripts/lib/reviewed-programs-record.ts` record. Sonicscan's page for the address marks
     the source "Exact Match", and its "Deployed Bytecode" is byte for byte the chain's. The four source files read
     are byte for byte the sources Sonicscan serves (the two the fee rests on are pinned by sha-256 in
     `SODAX_FEE_READING`). Not done: compiling the sources ourselves with the recorded settings (downloading the
     compiler was refused in the building agent's session); the two people can do it at the review.
  3. **Gated like piece C's entries, and on the upgrade watch** (condition 2). The row shows only inside a swap card
     (the switch, the entry's two-person review, S1), and only when that entry's review also covers the fee: its
     `fees` names exactly the implementation and code hash the fee was read from (`SODAX_FEE_READING` in
     `reviewed-programs.ts`), and the entry's upgrade-watch records include `sodax-intents`. A core test holds that pin
     equal to the upgrade watch's record, so a new record (after an upgrade) fails the build until the pin changes,
     and a changed pin no longer matches any signed `fees`: the row is off until the two people re-read the code.
     `check-reviewed-programs` names what a failing program carries ("affected: sodax-intents … the partner fee row").
  4. **What the row shows, and when it is red** (condition 3). "Fee", the amount in the input token, "Part of the
     {what you send}", "To" and the receiver whole (an account on Sonic; never "Your account"). The amber line
     "The fee is {n}% of what you send." when the fee is above 1% of the whole deposit ("You send", the amount the
     sentence names; not the intent's input), the percentage rounded up to two decimals. Red (today's window) for: any
     intent data that isn't exactly one 65-byte fee entry (type 1, a non-zero fee, a clean non-zero address); an array
     envelope of any kind, so **more than one fee entry is refused, equal or not** (chosen over showing the first, the
     one the chain pays); amounts that don't add up exactly (`inputAmount + fee` must equal the approval and the
     deposit; an input of 0 is refused); a review that doesn't cover the fee. A fee in another token can't be written:
     the fee is always the intent's input token, which the reader binds to the deposit's hub asset.
  5. **The vault sends `ownAddresses` beside a swap with one fee entry**: its reading takes the fee entry too
     (`fees: 'read'` in `sodax-own-addresses.ts`), or the row could never show. The mainnet demo's own reading still
     refuses every fee, unchanged.
  6. **"Part of what you send"** in place of "Part of the {amount}" when "You send" shows its amount in words ("about
     …"), so the sub-line never reads "Part of the about 0.001 ETH".
  7. **The two-person review still applies** (condition 4, D1078 decision 4): every entry stays unsigned and off; a
     draft of the fee lines for Mark Jones to re-read is `docs/program-review-drafts/sodax-intents-fee.md`. The Tech
     Lead approved the row's words on 2026-12-16 as written: "Fee", "Part of the {amount}", "Part of what you send", "To", "The fee is {n}% of what you send." (no "On Sonic"). The row still stays off until that review, including its recompile of the source.
  8. **When Sodax answers S2** (condition 5), the answer is checked against this reading of the code; any difference
     goes back to the Tech Lead before the row goes live.
- **Why.** The source answers what S2 asks better than a written reply could (an answer is a lead, not a source), and
  the row is honest only if the contract pays exactly what the bytes say: the code shows it does, and nothing else.
  Pinning the code hash to the review keeps that true only for the code that was read. Refusing every array keeps the
  reading to the one shape the SDK builds, so the window never has to explain which entry the chain uses. The amber
  threshold on "what you send" matches the sentence it shows, and the SDK's own 1% fee is then not amber.
- **Rejected.** Waiting for S2 (the code already answers it); the docs or the SDK as the source (D1078); showing the
  first of several fee entries (right only by the chain's rule, and a page could put a second one there to confuse);
  the amber line at 1% of the intent's input (a standard 1% fee would then always be amber, and the sentence says
  "what you send"); a fee row outside the reviewed card (it would show a partner's fee as checked without the rest of
  the swap read).
- Address impact: **none**.

Amends: D1078
